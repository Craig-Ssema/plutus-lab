// Read-only API keys for users, with scopes and a per-key rate limit.
// Only a hash is stored; the full key is shown once when it is created.

import crypto from 'node:crypto';
import { one, many, query } from './db.js';
import { audit, AUDIT } from './audit.js';

// Read-only by design.
export const SCOPES = ['portfolio:read', 'orders:read', 'watchlist:read', 'profile:read'];

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Mint a key. The plaintext is returned ONCE and never stored.
 *
 * prefix is stored in clear so a key can be identified in a log, a UI or an
 * abuse report without the secret being recoverable from any of them.
 */
export async function createKey(userId, name, scopes, rateLimit = 60) {
  const bad = scopes.filter((s) => !SCOPES.includes(s));
  if (bad.length) return { ok: false, reason: 'unknown_scope', bad };

  const secret = crypto.randomBytes(24).toString('base64url');
  const prefix = 'plk_' + crypto.randomBytes(4).toString('hex');
  const full = `${prefix}.${secret}`;

  const row = await one(
    `INSERT INTO api_keys (user_id, name, key_prefix, key_hash, scopes, rate_limit_per_min)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
    [userId, name, prefix, sha256(full), scopes, rateLimit]
  );
  return { ok: true, id: row.id, prefix, key: full, scopes, rateLimit };
}

export function listKeys(userId) {
  return many(
    `SELECT id, name, key_prefix, scopes, rate_limit_per_min,
            created_at, last_used_at, revoked_at, revoked_reason
       FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId]
  );
}

/** Revoke. Scoped at the query - another user's key id matches no row. */
export async function revokeKey(userId, id, reason = 'user') {
  return !!(await one(
    `UPDATE api_keys SET revoked_at = now(), revoked_reason = $3
      WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL
      RETURNING id`,
    [userId, id, reason]
  ));
}

// In-memory sliding window per key.
const hits = new Map();

function overLimit(keyId, perMin) {
  const now = Date.now();
  const win = hits.get(keyId)?.filter((t) => now - t < 60000) ?? [];
  win.push(now);
  hits.set(keyId, win);
  return win.length > perMin;
}

/**
 * Middleware factory: require a live key carrying `scope`.
 *
 * Note what it does NOT do: it never trusts the prefix alone. The prefix is
 * public by design (it appears in logs), so authenticating on it would mean
 * anyone who read a log could impersonate the key. The full value is hashed
 * and compared.
 */
export function requireApiKey(scope) {
  return async (req, res, next) => {
    const header = req.get('authorization') || '';
    const presented = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!presented) return res.status(401).json({ error: 'missing_api_key' });

    const row = await one(
      `SELECT k.id, k.user_id, k.scopes, k.rate_limit_per_min, k.revoked_at,
              k.key_prefix
         FROM api_keys k JOIN users u ON u.id = k.user_id
        WHERE k.key_hash = $1 AND u.deleted_at IS NULL`,
      [sha256(presented)]
    );

    if (!row) {
      // Do not say whether the prefix existed. "Unknown key" and "revoked
      // key" answering differently is an enumeration oracle.
      await audit(AUDIT.AUTHZ_DENIED, {
        severity: 'low', ip: req.ip, subject: 'apikey',
        detail: { reason: 'unknown_key' },
      });
      return res.status(401).json({ error: 'invalid_api_key' });
    }
    if (row.revoked_at) return res.status(401).json({ error: 'invalid_api_key' });

    if (!row.scopes.includes(scope)) {
      // Scope escalation attempt: a real key reaching for something it was not granted.
      await audit(AUDIT.AUTHZ_DENIED, {
        severity: 'medium', userId: row.user_id, ip: req.ip,
        subject: row.key_prefix,
        detail: { need: scope, has: row.scopes, reason: 'scope_escalation' },
      });
      return res.status(403).json({ error: 'insufficient_scope', need: scope });
    }

    if (overLimit(row.id, row.rate_limit_per_min)) {
      await audit(AUDIT.APIKEY_RATE_LIMITED, {
        severity: 'low', userId: row.user_id, ip: req.ip,
        subject: row.key_prefix, detail: { limit: row.rate_limit_per_min },
      });
      res.set('Retry-After', '60');
      return res.status(429).json({ error: 'rate_limited',
                                    limit: row.rate_limit_per_min });
    }

    // Fire-and-forget: last_used_at is useful for spotting a dormant key that suddenly wakes up, but
    // it must not add a write to the request's critical path.
    query(`UPDATE api_keys SET last_used_at = now() WHERE id = $1`, [row.id])
      .catch(() => {});

    req.apiKey = { id: row.id, userId: row.user_id, prefix: row.key_prefix,
                   scopes: row.scopes };
    next();
  };
}
