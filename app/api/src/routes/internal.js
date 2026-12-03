// POST /internal/contain - the endpoint the responder uses to act inside the app.
// It only answers the monitoring host's address with the right key; anyone else gets a 404.

import crypto from 'node:crypto';
import { one, many } from '../lib/db.js';
import { audit, AUDIT } from '../lib/audit.js';
import { blockLoginIp, releaseLoginIp, hardenAccount, loginIpState, accountState } from '../lib/ratelimit.js';

const FROM = process.env.CONTAIN_FROM || '10.20.40.10';
const KEY = process.env.CONTAIN_KEY || '';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

const peer = (req) => (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const keyOk = (got) => {
  const a = Buffer.from(String(got || '')), b = Buffer.from(KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const clampMs = (s) => Math.min(Math.max(Number(s) || 900, 60), 24 * 3600) * 1000;

async function activeSessions(userId, sinceMs = null) {
  const r = await one(
    `SELECT count(*)::int AS n FROM user_sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
        AND ($2::int IS NULL OR created_at > now() - ($2::int || ' seconds')::interval)`,
    [userId, sinceMs == null ? null : Math.round(sinceMs / 1000)]);
  return r.n;
}

async function revokeAll(userId, reason, sinceMs = null) {
  const rows = await many(
    `UPDATE user_sessions SET revoked_at = now(), revoked_reason = $2
      WHERE user_id = $1 AND revoked_at IS NULL
        AND ($3::int IS NULL OR created_at > now() - ($3::int || ' seconds')::interval)
      RETURNING id`,
    [userId, reason, sinceMs == null ? null : Math.round(sinceMs / 1000)]);
  return rows.length;
}

// Run 1: after revoke_sessions the attacker's API key still read
// alice's portfolio (HTTP 200). A key is a second way in, so it goes too.
async function revokeKeys(userId, reason) {
  const rows = await many(
    `UPDATE api_keys SET revoked_at = now(), revoked_reason = $2
      WHERE user_id = $1 AND revoked_at IS NULL RETURNING id`, [userId, reason]);
  return rows.length;
}

async function liveKeys(userId) {
  const r = await one(`SELECT count(*)::int AS n FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
  return r.n;
}

const ACTIONS = {
  // R4, source known: stop logins from that address.
  async block_login_ip({ target, ms }) {
    if (!IPV4.test(target)) throw new Error('target must be an IPv4 address');
    blockLoginIp(target, ms);
    const rb = loginIpState(target);
    return { changed: 1, verified: rb.blocked, readback: rb };
  },
  // Undo the above early, by hand, when the address turns out to be
  // shared by innocent users. Verified = the address is no longer blocked.
  async release_login_ip({ target }) {
    if (!IPV4.test(target)) throw new Error('target must be an IPv4 address');
    const was = loginIpState(target).blocked;
    const rb = releaseLoginIp(target);
    return { changed: was ? 1 : 0, verified: !rb.blocked, readback: rb };
  },
  // R4, attack spread over many sources: max delay on the account + sign out sessions started during
  // the attack window (a success amid stuffing is the likely takeover).
  async harden_account({ target, ms }) {
    if (!EMAIL.test(target)) throw new Error('target must be an email address');
    hardenAccount(target, ms);
    const u = await one(`SELECT id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL`, [target]);
    const revoked = u ? await revokeAll(u.id, 'responder:R4', ms) : 0;
    const left = u ? await activeSessions(u.id, ms) : 0;
    const rb = { ...accountState(target), recent_sessions_left: left };
    return { changed: revoked, verified: rb.hardened && left === 0, readback: rb };
  },
  // R5 dormant account / R6 cross-user requests: sign the user out everywhere,
  // And revoke the account's API keys.
  async revoke_sessions({ target, rule }) {
    if (!UUID.test(target)) throw new Error('target must be a user id');
    const revoked = await revokeAll(target, `responder:${rule || '?'}`);
    const keys = await revokeKeys(target, `responder:${rule || '?'}`);
    const left = await activeSessions(target);
    const keysLeft = await liveKeys(target);
    return { changed: revoked + keys, verified: left === 0 && keysLeft === 0,
             readback: { user_id: target, active_sessions: left, live_api_keys: keysLeft, keys_revoked: keys } };
  },
  // R9 sign-in from a new place - ONLY after an admin approved it.
  async lock_account({ target, rule }) {
    if (!UUID.test(target)) throw new Error('target must be a user id');
    const flagged = await one(
      `UPDATE users SET password_reset_required = true, updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [target]);
    const revoked = await revokeAll(target, `responder:${rule || 'R9'} (approved)`);
    const keys = await revokeKeys(target, `responder:${rule || 'R9'} (approved)`);
    const left = await activeSessions(target);
    const keysLeft = await liveKeys(target);
    const rb = await one(`SELECT password_reset_required AS reset FROM users WHERE id = $1`, [target]);
    return { changed: revoked + keys + (flagged ? 1 : 0),
             verified: !!rb?.reset && left === 0 && keysLeft === 0,
             readback: { user_id: target, password_reset_required: !!rb?.reset,
                         active_sessions: left, live_api_keys: keysLeft, keys_revoked: keys } };
  },
  // R7 - only ever sent after a human approved it (R7 is fixed at 'approve').
  async suspend_entries({ target, rule }) {
    if (!UUID.test(target)) throw new Error('target must be a user id');
    const rows = await many(
      `UPDATE competition_entries SET suspended_at = now(), suspended_reason = $2
        WHERE user_id = $1 AND suspended_at IS NULL RETURNING id`,
      [target, `responder:${rule || 'R7'} (approved)`]);
    const left = await one(`SELECT count(*)::int AS n FROM competition_entries
                             WHERE user_id = $1 AND suspended_at IS NULL`, [target]);
    return { changed: rows.length, verified: left.n === 0, readback: { user_id: target, unsuspended_entries: left.n } };
  },
};

export function mountInternal(app, wrap) {
  // mon-01 may use /internal/contain and nothing else.
  app.use((req, res, next) => {
    if (peer(req) === FROM && !req.path.startsWith('/internal/contain')) {
      return res.status(403).json({ error: 'responder may only call /internal/contain' });
    }
    next();
  });

  app.post('/internal/contain', wrap(async (req, res) => {
    if (!KEY) return res.status(404).end();
    if (peer(req) !== FROM || !keyOk(req.get('x-contain-key'))) {
      await audit(AUDIT.AUTHZ_DENIED, { severity: 'high', ip: peer(req), subject: '/internal/contain',
                                        detail: { note: 'containment endpoint: wrong peer or key' } });
      return res.status(404).end();     // indistinguishable from "no such route"
    }
    const { action, target, duration_s, incident, rule } = req.body || {};
    const fn = ACTIONS[action];
    if (!fn) return res.status(400).json({ ok: false, error: 'unknown action' });
    const t0 = Date.now();
    let out;
    try {
      out = await fn({ target: String(target || ''), ms: clampMs(duration_s), rule });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
    await audit(AUDIT.RESPONDER_ACTION, {
      severity: 'high', ip: peer(req), subject: `${action}:${target}`,
      detail: { action, rule, incident, by: 'responder', changed: out.changed,
                verified: out.verified, ms: Date.now() - t0 },
    });
    res.json({ ok: true, action, target, ...out, ms: Date.now() - t0 });
  }));
}
