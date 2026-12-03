// Learn progress, support messages and the service status line on the v3 Support page.

import { many, one, query } from '../lib/db.js';

const SLUG = /^[a-z0-9-]{3,40}$/;
const SECTION = /^[a-z0-9-]{1,40}$/;
const TICKETS_PER_DAY = 5;

export function mountHelp(app, { requireAuth, requireAdmin, wrap }) {
  // ---- status: what the Support page's "all systems normal" line is based on
  app.get('/api/service-status', wrap(async (_req, res) => {
    const r = await one(
      `SELECT (SELECT max(updated_at) FROM assets WHERE type = 'crypto') AS crypto_at,
              (SELECT max(updated_at) FROM assets WHERE type = 'stock')  AS stock_at,
              (SELECT max(fetched_at) FROM news_articles)                AS news_at,
              (SELECT max(taken_at) FROM leaderboard_snapshots)          AS snapshot_at,
              now() AS now`);
    const age = (t) => (t ? Math.round((new Date(r.now) - new Date(t)) / 1000) : null);
    const crypto = age(r.crypto_at);
    // Prices are the thing everything else depends on; the feeder ticks about
    // every 90 s, so more than 10 minutes means it has stopped.
    const prices = crypto == null ? 'unknown' : crypto < 600 ? 'ok' : 'stale';
    res.json({
      ok: prices === 'ok',
      prices, prices_age_s: crypto, stocks_age_s: age(r.stock_at),
      news_age_s: age(r.news_at), standings_age_s: age(r.snapshot_at),
    });
  }));

  // ---- guide progress -----------------------------------------------------
  app.get('/api/me/learn', requireAuth, wrap(async (req, res) => {
    res.json(await many(
      `SELECT guide, sections, finished_at, updated_at FROM guide_progress WHERE user_id = $1`, [req.auth.userId]));
  }));

  // body: { section, finished? } - adds one section to what you have read.
  app.post('/api/me/learn/:guide', requireAuth, wrap(async (req, res) => {
    const guide = String(req.params.guide);
    const section = String(req.body?.section || '');
    if (!SLUG.test(guide) || !SECTION.test(section)) return res.status(400).json({ error: 'bad_guide' });
    const finished = req.body?.finished === true;
    res.json(await one(
      `INSERT INTO guide_progress (user_id, guide, sections, finished_at)
       VALUES ($1, $2, ARRAY[$3], CASE WHEN $4 THEN now() END)
       ON CONFLICT (user_id, guide) DO UPDATE SET
         sections = CASE WHEN $3 = ANY (guide_progress.sections) THEN guide_progress.sections
                         ELSE array_append(guide_progress.sections, $3) END,
         finished_at = coalesce(guide_progress.finished_at, CASE WHEN $4 THEN now() END),
         updated_at = now()
       RETURNING guide, sections, finished_at`, [req.auth.userId, guide, section, finished]));
  }));

  app.delete('/api/me/learn/:guide', requireAuth, wrap(async (req, res) => {
    await query(`DELETE FROM guide_progress WHERE user_id = $1 AND guide = $2`, [req.auth.userId, String(req.params.guide)]);
    res.json({ ok: true });
  }));

  // ---- support messages ---------------------------------------------------
  app.get('/api/me/support', requireAuth, wrap(async (req, res) => {
    res.json(await many(
      `SELECT id, subject, message, status, reply, replied_at, created_at
         FROM support_tickets WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [req.auth.userId]));
  }));

  app.post('/api/me/support', requireAuth, wrap(async (req, res) => {
    const subject = String(req.body?.subject || '').trim();
    const message = String(req.body?.message || '').trim();
    const page = String(req.body?.page || '').slice(0, 120) || null;
    if (subject.length < 3 || subject.length > 140) return res.status(400).json({ error: 'bad_subject' });
    if (message.length < 10 || message.length > 4000) return res.status(400).json({ error: 'bad_message' });
    const n = await one(
      `SELECT count(*)::int AS n FROM support_tickets WHERE user_id = $1 AND created_at > now() - interval '1 day'`,
      [req.auth.userId]);
    if (n.n >= TICKETS_PER_DAY) return res.status(429).json({ error: 'ticket_limit', limit: TICKETS_PER_DAY });
    res.status(201).json(await one(
      `INSERT INTO support_tickets (user_id, subject, message, page) VALUES ($1,$2,$3,$4)
       RETURNING id, subject, status, created_at`, [req.auth.userId, subject, message, page]));
  }));

  // ---- admin: read and answer ---------------------------------------------
  app.get('/api/admin/support', requireAuth, requireAdmin, wrap(async (req, res) => {
    const status = ['open', 'answered', 'closed'].includes(req.query.status) ? req.query.status : null;
    res.json(await many(
      `SELECT t.id, t.subject, t.message, t.page, t.status, t.reply, t.replied_at, t.created_at,
              p.username
         FROM support_tickets t LEFT JOIN profiles p ON p.id = t.user_id
        WHERE ($1::text IS NULL OR t.status = $1)
        ORDER BY (t.status = 'open') DESC, t.created_at DESC LIMIT 100`, [status]));
  }));

  app.post('/api/admin/support/:id/reply', requireAuth, requireAdmin, wrap(async (req, res) => {
    const reply = String(req.body?.reply || '').trim();
    const close = req.body?.close === true;
    if (!reply && !close) return res.status(400).json({ error: 'empty_reply' });
    const row = await one(
      `UPDATE support_tickets
          SET reply = coalesce(nullif($2, ''), reply),
              status = CASE WHEN $3 THEN 'closed' ELSE 'answered' END,
              replied_by = $4, replied_at = now()
        WHERE id = $1 RETURNING id, status`, [req.params.id, reply, close, req.auth.userId]);
    if (!row) return res.status(404).json({ error: 'not_found' });
    res.json(row);
  }));
}
