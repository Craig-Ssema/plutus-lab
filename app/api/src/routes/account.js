// Public profile (/u/:username) and account settings: password change, signing out other
// devices, privacy choices and account deletion.

import { many, one, query, tx } from '../lib/db.js';
import { audit, AUDIT } from '../lib/audit.js';
import { hashPassword, checkPassword } from '../lib/auth.js';
import { portfolioFor } from '../lib/mainOrders.js';

const MIN_PASSWORD = 12;

export function mountAccount(app, { requireAuth, wrap }) {
  // ---- public profile ---------------------------------------------------------
  app.get('/api/profile/:username', requireAuth, wrap(async (req, res) => {
    const me = req.auth.userId;
    const p = await one(
      `SELECT p.id, p.username, p.full_name, p.bio, p.avatar_url, p.created_at, p.show_holdings, p.dm_open,
              (SELECT count(*)::int FROM follows f WHERE f.following_id = p.id) AS followers,
              (SELECT count(*)::int FROM follows f WHERE f.follower_id  = p.id) AS following_count,
              EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.following_id = p.id) AS following,
              EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = p.id AND f.following_id = $1) AS follows_you,
              (p.id = $1) AS is_me
         FROM profiles p JOIN users u ON u.id = p.id AND u.deleted_at IS NULL
        WHERE lower(p.username) = lower($2)`, [me, String(req.params.username || '')]);
    if (!p) return res.status(404).json({ error: 'not_found' });

    // Public competitions only (duels are private), latest snapshot per entry.
    const comps = await many(
      `SELECT c.id, c.name, c.format, c.status, c.series, c.starts_at, c.ends_at,
              coalesce(e.final_rank, s.rank) AS rank, s.return_pct,
              (SELECT count(*)::int FROM competition_entries x WHERE x.competition_id = c.id AND NOT x.disqualified) AS entrants
         FROM competition_entries e
         JOIN competitions c ON c.id = e.competition_id AND c.visibility = 'PUBLIC'
         LEFT JOIN LATERAL (SELECT rank, return_pct FROM leaderboard_snapshots ls
                             WHERE ls.entry_id = e.id ORDER BY taken_at DESC LIMIT 1) s ON true
        WHERE e.user_id = $1 AND NOT e.disqualified
        ORDER BY (c.status = 'RUNNING') DESC, c.ends_at DESC LIMIT 20`, [p.id]);
    const season = comps.find((c) => c.series === 'season-monthly' && c.status === 'RUNNING') || null;

    const duel = await one(
      `SELECT count(*) FILTER (WHERE e.final_rank = 1 AND n.n = 2)::int AS wins,
              count(*) FILTER (WHERE e.final_rank = 2)::int AS losses
         FROM competition_entries e
         JOIN competitions c ON c.id = e.competition_id AND c.format = 'DUEL' AND c.status = 'CLOSED'
         CROSS JOIN LATERAL (SELECT count(*) AS n FROM competition_entries y WHERE y.competition_id = c.id) n
        WHERE e.user_id = $1`, [p.id]);
    const sprintWins = comps.filter((c) => c.format === 'SPRINT' && c.status === 'CLOSED' && Number(c.rank) === 1).length;

    // Bull/bear calls in the last 90 days, judged against the price then (last hourly close at or
    // before the post, else the daily one) and now.
    const posts = await many(
      `SELECT p.id, p.content, p.created_at, p.sentiment, p.symbol,
              (SELECT count(*)::int FROM post_votes v WHERE v.post_id = p.id AND v.vote = 1)  AS agree,
              (SELECT count(*)::int FROM post_votes v WHERE v.post_id = p.id AND v.vote = -1) AS disagree,
              (SELECT count(*)::int FROM posts r WHERE r.parent_id = p.id) AS replies,
              a.price AS now_price,
              (SELECT c.close FROM asset_candles c WHERE c.asset_id = a.id AND c.bucket <= p.created_at
                ORDER BY (c.resolution = 'hour') DESC, c.bucket DESC LIMIT 1) AS then_price,
              (SELECT json_build_object('side', o.type, 'amount', o.amount, 'price', o.price, 'at', o.created_at, 'symbol', oa.symbol, 'now', oa.price)
                 FROM orders o JOIN assets oa ON oa.id = o.asset_id
                WHERE o.id = p.order_id AND o.user_id = p.user_id) AS fill
         FROM posts p LEFT JOIN assets a ON a.symbol = p.symbol
        WHERE p.user_id = $1 AND p.parent_id IS NULL
        ORDER BY p.created_at DESC LIMIT 40`, [p.id]);
    let callsJudged = 0, callsRight = 0;
    for (const x of posts) {
      x.move_pct = x.sentiment && x.then_price && x.now_price
        ? ((Number(x.now_price) - Number(x.then_price)) / Number(x.then_price)) * 100 : null;
      x.right = null;
      if (x.move_pct != null && Date.now() - new Date(x.created_at) > 864e5
          && Date.now() - new Date(x.created_at) < 90 * 864e5) {
        x.right = x.sentiment === 'bull' ? x.move_pct > 0 : x.move_pct < 0;
        callsJudged++; if (x.right) callsRight++;
      }
      delete x.now_price; delete x.then_price;
    }

    let holdings = null;
    if (p.show_holdings || p.is_me) {
      const pf = await portfolioFor(p.id);
      holdings = (pf.holdings || pf.positions || []).filter((h) => Number(h.quantity) > 0).map((h) => ({
        symbol: h.symbol, weight_pct: h.weight ?? null,
        return_pct: h.avg_price || h.avg_cost ? ((Number(h.price ?? h.last_price) - Number(h.avg_price ?? h.avg_cost)) / Number(h.avg_price ?? h.avg_cost)) * 100 : null,
      }));
    }

    res.json({
      profile: { ...p, dm_open: undefined },
      can_message: !p.is_me && (p.dm_open || p.following),
      stats: { season, duels: duel, sprint_wins: sprintWins, calls: { judged: callsJudged, right: callsRight } },
      posts, comps, holdings, holdings_public: p.show_holdings,
    });
  }));

  // ---- own settings ------------------------------------------------------------
  app.get('/api/me/settings', requireAuth, wrap(async (req, res) => {
    res.json(await one(
      `SELECT p.username, p.full_name, p.bio, p.avatar_url, p.phone_number, p.show_holdings, p.dm_open, u.email, u.created_at
         FROM profiles p JOIN users u ON u.id = p.id WHERE p.id = $1`, [req.auth.userId]));
  }));

  app.post('/api/me/password', requireAuth, wrap(async (req, res) => {
    const { current, next } = req.body || {};
    if (typeof next !== 'string' || next.length < MIN_PASSWORD)
      return res.status(400).json({ error: 'weak_password', min: MIN_PASSWORD });
    if (next.length > 200) return res.status(400).json({ error: 'too_long' });
    const u = await one(`SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL`, [req.auth.userId]);
    if (!u || !(await checkPassword(u.password_hash, String(current || '')))) {
      await audit(AUDIT.LOGIN_FAILED, { severity: 'medium', userId: req.auth.userId, sessionId: req.auth.sessionId,
        ip: req.clientIp, detail: { where: 'password_change' } });
      return res.status(403).json({ error: 'wrong_password' });
    }
    const hash = await hashPassword(next);
    const ended = await tx(async (client) => {
      await client.query(`UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1`, [req.auth.userId, hash]);
      // Every other session ends: a changed password is usually a response to
      // someone else having it.
      const r = await client.query(
        `UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'password_change'
          WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, [req.auth.userId, req.auth.sessionId]);
      return r.rowCount;
    });
    await audit(AUDIT.SESSION_REVOKED, { severity: 'info', userId: req.auth.userId, sessionId: req.auth.sessionId,
      ip: req.clientIp, detail: { reason: 'password_change', ended } });
    res.json({ ok: true, other_sessions_ended: ended });
  }));

  app.post('/api/me/sessions/revoke-others', requireAuth, wrap(async (req, res) => {
    const r = await query(
      `UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'user'
        WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, [req.auth.userId, req.auth.sessionId]);
    await audit(AUDIT.SESSION_REVOKED, { severity: 'info', userId: req.auth.userId, sessionId: req.auth.sessionId,
      ip: req.clientIp, detail: { reason: 'user_signed_out_others', ended: r.rowCount } });
    res.json({ ok: true, ended: r.rowCount });
  }));

  // Delete the account: password + the word DELETE.
  app.post('/api/me/delete', requireAuth, wrap(async (req, res) => {
    const { password, confirm } = req.body || {};
    if (confirm !== 'DELETE') return res.status(400).json({ error: 'confirm_required' });
    const u = await one(`SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL`, [req.auth.userId]);
    if (!u || !(await checkPassword(u.password_hash, String(password || ''))))
      return res.status(403).json({ error: 'wrong_password' });
    const uid = req.auth.userId;
    await tx(async (client) => {
      for (const sql of [
        `DELETE FROM posts WHERE user_id = $1`,
        `DELETE FROM post_votes WHERE user_id = $1`,
        `DELETE FROM post_likes WHERE user_id = $1`,
        `DELETE FROM follows WHERE follower_id = $1 OR following_id = $1`,
        `DELETE FROM group_members WHERE user_id = $1`,
        `DELETE FROM community_messages WHERE user_id = $1`,
        `DELETE FROM direct_messages WHERE sender_id = $1 OR receiver_id = $1`,
        `UPDATE profiles SET username = 'deleted-' || left(replace(id::text, '-', ''), 10), full_name = NULL, bio = NULL,
                avatar_url = NULL, website = NULL, phone_number = NULL, show_holdings = false WHERE id = $1`,
        `UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'account_deleted' WHERE user_id = $1 AND revoked_at IS NULL`,
        `UPDATE users SET deleted_at = now(), updated_at = now() WHERE id = $1`,
      ]) await client.query(sql, [uid]);
      await client.query(
        `INSERT INTO user_deletion_audit (target_user, performed_by, hard_delete, details) VALUES ($1, $1, false, $2)`,
        [uid, JSON.stringify({ via: 'settings', ip: req.clientIp })]);
    });
    await audit(AUDIT.SESSION_REVOKED, { severity: 'medium', userId: uid, sessionId: req.auth.sessionId,
      ip: req.clientIp, detail: { reason: 'account_deleted' } });
    res.json({ ok: true });
  }));
}
