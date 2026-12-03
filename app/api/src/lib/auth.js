// Registration, login, and the middleware that puts a VERIFIED identity on
// the request.

import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { config } from './config.js';
import { one, query } from './db.js';
import { audit, AUDIT } from './audit.js';
import { issueAccessToken, issueRefreshToken, verifyAccessToken } from './tokens.js';

export const hashPassword = (pw) => argonHash(pw, config.argon2);

export async function checkPassword(hash, pw) {
  try {
    return await argonVerify(hash, pw);
  } catch {
    // A malformed stored hash must read as "wrong password", not as an
    // exception that a caller might treat as success.
    return false;
  }
}

export async function register({ email, password, username, ip, userAgent }) {
  const pwHash = await hashPassword(password);
  const user = await one(
    `INSERT INTO users (email, password_hash) VALUES ($1,$2)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, is_admin`,
    [email, pwHash]
  );
  // No row means the address is taken.
  if (!user) return { ok: false, reason: 'unavailable' };
  try {
    await query(`INSERT INTO profiles (id, username) VALUES ($1,$2)`,
                [user.id, username || null]);
  } catch (err) {
    // Handle already taken (unique violation): undo the user row, or it is left behind with no profile
    // and the email can never sign up again.
    await query(`DELETE FROM users WHERE id = $1`, [user.id]);
    if (err.code === '23505') return { ok: false, reason: 'unavailable' };
    throw err;
  }
  return startSession({ user, ip, userAgent });
}

export async function login({ email, password, ip, userAgent }) {
  const user = await one(
    `SELECT id, password_hash, is_admin, password_reset_required FROM users
      WHERE email = $1 AND deleted_at IS NULL`,
    [email]
  );

  if (!user) {
    // Spend the same time as a real verification would.
    await hashPassword(password);
    await recordLogin({ userId: null, email, ok: false,
                        failure: 'no_such_user', ip, userAgent });
    return { ok: false, reason: 'invalid_credentials' };
  }

  if (!(await checkPassword(user.password_hash, password))) {
    await recordLogin({ userId: user.id, email, ok: false,
                        failure: 'bad_password', ip, userAgent });
    return { ok: false, reason: 'invalid_credentials' };
  }

  // An admin locked this account after a takeover (R9, lock_account).
  if (user.password_reset_required) {
    await recordLogin({ userId: user.id, email, ok: false,
                        failure: 'password_reset_required', ip, userAgent });
    return { ok: false, reason: 'password_reset_required' };
  }

  await checkDormant({ userId: user.id, email, ip });
  await checkNewSource({ userId: user.id, email, ip });
  await recordLogin({ userId: user.id, email, ok: true, ip, userAgent });
  await audit(AUDIT.LOGIN_OK, { severity: 'info', userId: user.id, ip, subject: email });
  return startSession({ user, ip, userAgent });
}

// Rule R9: a sign-in from a new place.
const NEW_SOURCE_DAYS = Number(process.env.NEW_SOURCE_DAYS || 30);
async function checkNewSource({ userId, email, ip }) {
  if (!ip) return;
  try {
    const r = await one(
      `SELECT count(*)::int                                    AS recent,
              count(*) FILTER (WHERE ip = $2::inet)::int       AS here,
              array_agg(DISTINCT host(ip)) FILTER (WHERE ip IS NOT NULL) AS known
         FROM login_history
        WHERE user_id = $1 AND succeeded
          AND created_at > now() - ($3 || ' days')::interval`,
      [userId, ip, String(NEW_SOURCE_DAYS)]);
    if (!r || r.recent === 0 || r.here > 0) return;
    const busy = await one(
      `SELECT count(*)::int AS n FROM user_sessions
        WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
          AND ip IS DISTINCT FROM $2::inet
          AND last_seen_at > now() - interval '15 minutes'`, [userId, ip]);
    await audit(AUDIT.NEW_SOURCE, {
      severity: busy?.n > 0 ? 'high' : 'medium', userId, ip, subject: email,
      detail: { known_ips: (r.known || []).slice(0, 5).join(','), days: NEW_SOURCE_DAYS,
                active_elsewhere: busy?.n || 0 },
    });
  } catch (err) {
    console.error('[auth] new-source check failed: %s', err.message);
  }
}

// Rule 5: a dormant account suddenly active.
const DORMANT_DAYS = Number(process.env.DORMANT_DAYS || 30);
async function checkDormant({ userId, email, ip }) {
  try {
    const r = await one(
      `SELECT COALESCE(
                (SELECT max(created_at) FROM login_history
                  WHERE user_id = $1 AND succeeded),
                u.created_at) AS last_used
         FROM users u WHERE u.id = $1`, [userId]);
    if (!r?.last_used) return;
    const days = (Date.now() - new Date(r.last_used).getTime()) / 86400000;
    if (days >= DORMANT_DAYS) {
      await audit(AUDIT.DORMANT_REACTIVATED, {
        severity: 'high', userId, ip, subject: email,
        detail: { days_dormant: Math.floor(days),
                  last_used: new Date(r.last_used).toISOString(),
                  threshold_days: DORMANT_DAYS },
      });
    }
  } catch (err) {
    console.error('[auth] dormant check failed: %s', err.message);
  }
}

async function recordLogin({ userId, email, ok, failure = null, ip, userAgent }) {
  await query(
    `INSERT INTO login_history (user_id, email_tried, succeeded, failure, ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [userId, email, ok, failure, ip || null, userAgent || null]
  );
  if (!ok) {
    await audit(AUDIT.LOGIN_FAILED, {
      severity: 'low', userId, ip, subject: email, detail: { failure },
    });
  }
}

async function startSession({ user, ip, userAgent }) {
  const session = await one(
    `INSERT INTO user_sessions (user_id, expires_at, ip, user_agent)
     VALUES ($1, now() + ($2 || ' seconds')::interval, $3, $4)
     RETURNING id`,
    [user.id, String(config.jwt.refreshTtlSeconds), ip || null, userAgent || null]
  );
  const access  = await issueAccessToken({
    userId: user.id, sessionId: session.id, isAdmin: user.is_admin });
  const refresh = await issueRefreshToken(session.id);
  return { ok: true, access, refresh: refresh.raw,
           userId: user.id, sessionId: session.id };
}

/**
 * Express middleware: attach a VERIFIED identity, or 401.
 *
 * Two checks, not one:
 *
 *   1. The token's signature is verified. A tampered sub fails here.
 *   2. The session it names is looked up and must still be live.
 *
 * The second is what makes containment possible at all. A JWT is valid until
 * it expires no matter what the server thinks, so without a session check
 * the responder could not revoke anything - it could only wait. The
 * cost is one indexed lookup per request, which is the right trade for being
 * able to say "contained" and mean it.
 */
export function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'missing_token' });

  verifyAccessToken(token)
    .then(async (claims) => {
      let session;
      try {
        session = await one(
          `SELECT s.id, s.user_id, s.revoked_at, s.expires_at, u.is_admin
             FROM user_sessions s JOIN users u ON u.id = s.user_id
            WHERE s.id = $1 AND u.deleted_at IS NULL`,
          [claims.sid]
        );
      } catch {
        // With the DATA link down this used to fall through to the 401 below, and the browser signed
        // everyone out.
        return res.status(503).json({ error: 'auth_unavailable' });
      }
      if (!session) return res.status(401).json({ error: 'unknown_session' });
      if (session.revoked_at) return res.status(401).json({ error: 'session_revoked' });
      if (new Date(session.expires_at) <= new Date())
        return res.status(401).json({ error: 'session_expired' });

      // The token says who it is; the DATABASE says whether that is still true.
      if (session.user_id !== claims.sub)
        return res.status(401).json({ error: 'session_user_mismatch' });

      req.auth = {
        userId: session.user_id,
        sessionId: session.id,
        isAdmin: session.is_admin,
        ip: req.ip,
      };
      next();
    })
    .catch(() => res.status(401).json({ error: 'invalid_token' }));
}

/**
 * Like requireAuth, but never refuses: a valid token sets req.auth, anything
 * else leaves it undefined and the request carries on as anonymous. For
 * public pages that show a signed-in person a little more (their own private
 * duels). The same session checks apply - a revoked session is anonymous
 * here, never "half signed in".
 */
export function optionalAuth(req, res, next) {
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) return next();
  requireAuth(req, {
    status: () => ({ json: () => { req.auth = undefined; next(); } }),
  }, next);
}

export function requireAdmin(req, res, next) {
  if (!req.auth?.isAdmin) {
    audit(AUDIT.AUTHZ_DENIED, {
      severity: 'medium', userId: req.auth?.userId, sessionId: req.auth?.sessionId,
      ip: req.ip, subject: req.originalUrl, detail: { need: 'admin' },
    });
    return res.status(403).json({ error: 'forbidden' });
  }
  next();
}
