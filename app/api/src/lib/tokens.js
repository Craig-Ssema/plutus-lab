// Access and refresh tokens (HS256 via jose). Short-lived access tokens and rotating refresh tokens.

import { SignJWT, jwtVerify } from 'jose';
import crypto from 'node:crypto';
import { config } from './config.js';
import { query, one, tx } from './db.js';
import { audit, AUDIT } from './audit.js';

const key = new TextEncoder().encode(config.jwt.secret);

export async function issueAccessToken({ userId, sessionId, isAdmin }) {
  return new SignJWT({ sid: sessionId, adm: !!isAdmin })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(config.jwt.issuer)
    .setAudience(config.jwt.audience)
    .setIssuedAt()
    .setExpirationTime(`${config.jwt.accessTtlSeconds}s`)
    .sign(key);
}

/**
 * Verify an access token.
 *
 * jwtVerify checks the SIGNATURE, and issuer, audience and expiry. This is
 * the whole point: the test is that a tampered JWT with sub
 * swapped alice -> bob must be REJECTED. It is rejected here, because
 * changing any byte of the payload invalidates the signature. Nothing in
 * this codebase may read a claim from a decoded-but-unverified token - that
 * single shortcut is the entire vulnerability.
 */
export async function verifyAccessToken(token) {
  const { payload } = await jwtVerify(token, key, {
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    algorithms: ['HS256'],   // pinned: never let the token choose its own alg
  });
  return payload;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Issue a refresh token for a session.
 *
 * Only the HASH is stored. A database read - by a backup, a log, or an
 * attacker with the app role - yields nothing usable.
 */
export async function issueRefreshToken(sessionId, client = null) {
  const raw = crypto.randomBytes(48).toString('base64url');
  const run = client ? client.query.bind(client) : query;
  const row = await run(
    `INSERT INTO refresh_tokens (session_id, token_hash, expires_at)
     VALUES ($1, $2, now() + ($3 || ' seconds')::interval)
     RETURNING id`,
    [sessionId, sha256(raw), String(config.jwt.refreshTtlSeconds)]
  );
  return { raw, id: row.rows[0].id };
}

/**
 * Rotate a refresh token, with reuse detection.
 *
 * Every use issues a NEW token and marks the old one used, recording what it
 * became in rotated_to. That chain is what makes theft detectable: a stolen
 * token is presented a second time after the legitimate client has already
 * rotated it, and a second presentation of an already-used token can only
 * mean two parties hold it.
 *
 * When that happens the whole SESSION is revoked, not just the token. The
 * attacker has one token; the victim's client has the next one. Revoking
 * only the presented token would leave whichever party rotated last still
 * holding a live session, and there is no way to tell from here which party
 * that is. Killing the session logs both out - the victim signs in again,
 * the attacker cannot.
 */
export async function rotateRefreshToken(rawToken, ctx = {}) {
  const hash = sha256(rawToken);
  return tx(async (client) => {
    const { rows } = await client.query(
      `SELECT rt.id, rt.session_id, rt.used_at, rt.expires_at,
              s.user_id, s.revoked_at, u.is_admin
         FROM refresh_tokens rt
         JOIN user_sessions s ON s.id = rt.session_id
         JOIN users u         ON u.id = s.user_id
        WHERE rt.token_hash = $1
        FOR UPDATE OF rt`,
      [hash]
    );
    const row = rows[0];
    if (!row) return { ok: false, reason: 'unknown_token' };

    if (row.used_at) {
      // REUSE. Burn the session and say so loudly.
      await client.query(
        `UPDATE user_sessions
            SET revoked_at = now(), revoked_reason = 'refresh_reuse'
          WHERE id = $1 AND revoked_at IS NULL`,
        [row.session_id]
      );
      await audit(AUDIT.TOKEN_REUSE, {
        severity: 'high', userId: row.user_id, sessionId: row.session_id,
        ip: ctx.ip || null,
        detail: { note: 'refresh token presented twice; session revoked' },
      });
      return { ok: false, reason: 'token_reuse' };
    }

    if (row.revoked_at) return { ok: false, reason: 'session_revoked' };
    if (new Date(row.expires_at) <= new Date()) return { ok: false, reason: 'expired' };

    const next = await issueRefreshToken(row.session_id, client);
    await client.query(
      `UPDATE refresh_tokens SET used_at = now(), rotated_to = $2 WHERE id = $1`,
      [row.id, next.id]
    );
    await client.query(
      `UPDATE user_sessions SET last_seen_at = now() WHERE id = $1`,
      [row.session_id]
    );

    const access = await issueAccessToken({
      userId: row.user_id, sessionId: row.session_id, isAdmin: row.is_admin,
    });
    return { ok: true, access, refresh: next.raw,
             userId: row.user_id, sessionId: row.session_id };
  });
}

/** Revoke a session. Used by /logout AND by the responder. */
export async function revokeSession(sessionId, reason, actor = {}) {
  const row = await one(
    `UPDATE user_sessions
        SET revoked_at = now(), revoked_reason = $2
      WHERE id = $1 AND revoked_at IS NULL
      RETURNING user_id`,
    [sessionId, reason]
  );
  if (row) {
    await audit(AUDIT.SESSION_REVOKED, {
      severity: reason === 'responder' ? 'high' : 'info',
      userId: row.user_id, sessionId, ip: actor.ip || null,
      detail: { reason },
    });
  }
  return !!row;
}
