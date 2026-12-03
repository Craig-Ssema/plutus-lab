// Duel matchmaking, player search and practice bots.
// Bots are always labelled and only play duels with no entry fee or prize.

import { many, one, tx } from '../lib/db.js';
import { audit, AUDIT } from '../lib/audit.js';
import { publish } from '../lib/realtime.js';
import { placeOrder } from '../lib/orders.js';
import { loadComp, pricesFor } from '../lib/compclock.js';

const LENGTHS = { 0.25: 15, 1: 60, 24: 1440, 72: 4320 };      // hours -> minutes
const BOT_AFTER_MS = 20_000;
const MATCH_DAILY_LIMIT = 30;
const label = (m) => (m < 60 ? `${m}-minute` : m === 60 ? '1-hour' : `${m / 1440}-day`);

async function makeDuel(client, creator, invited, minutes, via) {
  const names = await client.query('SELECT id, username FROM profiles WHERE id = ANY($1)', [[creator, invited]]);
  const nm = Object.fromEntries(names.rows.map((r) => [r.id, r.username]));
  const c = (await client.query(
    `INSERT INTO competitions
       (name, description, starts_at, ends_at, starting_balance, status,
        created_by, format, visibility, invited_user_id, max_participants)
     VALUES ($1, $2, now(), now() + make_interval(mins => $3), 10000,
             'RUNNING', $4, 'DUEL', 'PRIVATE', $5, 2)
     RETURNING id, ends_at`,
    [`${nm[creator]} vs ${nm[invited]}`,
     `A ${label(minutes)} duel (${via}). Same $10,000, same prices. Best return wins.`,
     minutes, creator, invited])).rows[0];
  for (const uid of [creator, invited]) {               // both chose to play: both are in from the start
    const e = (await client.query(
      'INSERT INTO competition_entries (competition_id, user_id) VALUES ($1, $2) RETURNING id', [c.id, uid])).rows[0];
    await client.query('INSERT INTO competition_wallets (entry_id, cash) VALUES ($1, 10000)', [e.id]);
  }
  return c;
}

async function overLimit(uid) {
  const r = await one(
    `SELECT count(*)::int AS n FROM competitions
      WHERE format = 'DUEL' AND created_at > now() - interval '24 hours'
        AND (created_by = $1 OR invited_user_id = $1)`, [uid]);
  return r.n >= MATCH_DAILY_LIMIT;
}

async function pairWithBot(uid, minutes) {
  const bot = await one(
    `SELECT p.id, p.username FROM profiles p JOIN users u ON u.id = p.id
      WHERE p.is_bot AND u.deleted_at IS NULL ORDER BY random() LIMIT 1`);
  if (!bot) return null;
  const c = await tx(async (client) => {
    await client.query('DELETE FROM duel_queue WHERE user_id = $1', [uid]);
    return makeDuel(client, uid, bot.id, minutes, 'practice bot');
  });
  return { matched: true, id: c.id, ends_at: c.ends_at, opponent: bot.username, bot: true };
}

export function mountMatchmaking(app, { requireAuth, wrap }) {
  app.post('/api/duels/queue', requireAuth, wrap(async (req, res) => {
    const minutes = LENGTHS[Number(req.body?.hours)];
    if (!minutes) return res.status(400).json({ error: 'bad_duration', allowed: Object.keys(LENGTHS).map(Number) });
    const me = req.auth.userId;
    if (await overLimit(me)) return res.status(429).json({ error: 'duel_limit', limit: MATCH_DAILY_LIMIT });
    const out = await tx(async (client) => {
      const other = (await client.query(
        `SELECT q.user_id, p.username FROM duel_queue q JOIN profiles p ON p.id = q.user_id
          WHERE q.minutes = $1 AND q.matched_competition_id IS NULL AND q.user_id <> $2
          ORDER BY q.queued_at LIMIT 1 FOR UPDATE OF q SKIP LOCKED`, [minutes, me])).rows[0];
      if (!other) {
        await client.query(
          `INSERT INTO duel_queue (user_id, minutes) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET minutes = $2, queued_at = now(), matched_competition_id = NULL, matched_at = NULL`,
          [me, minutes]);
        return { queued: true, minutes };
      }
      const c = await makeDuel(client, other.user_id, me, minutes, 'matched');
      await client.query('UPDATE duel_queue SET matched_competition_id = $1, matched_at = now() WHERE user_id = $2', [c.id, other.user_id]);
      await client.query('DELETE FROM duel_queue WHERE user_id = $1', [me]);
      return { matched: true, id: c.id, ends_at: c.ends_at, opponent: other.username, other: other.user_id };
    });
    if (out.matched) {
      publish(`user:${out.other}`, 'duel_matched', { competitionId: out.id });
      await audit(AUDIT.COMPETITION_DUEL, { severity: 'low', userId: me, sessionId: req.auth.sessionId, ip: req.clientIp,
        subject: `competition:${out.id}`, detail: { via: 'matchmaking', minutes } });
      delete out.other;
      return res.status(201).json(out);
    }
    const waiting = await one('SELECT count(*)::int AS n FROM duel_queue WHERE minutes = $1 AND matched_competition_id IS NULL', [minutes]);
    res.status(202).json({ ...out, waiting: waiting.n });
  }));

  app.get('/api/duels/queue', requireAuth, wrap(async (req, res) => {
    const me = req.auth.userId;
    const row = await one(
      `SELECT q.minutes, q.queued_at, q.matched_competition_id,
              (SELECT p.username FROM competitions c JOIN profiles p ON p.id = c.invited_user_id
                WHERE c.id = q.matched_competition_id) AS opponent
         FROM duel_queue q WHERE q.user_id = $1`, [me]);
    const counts = await many(
      'SELECT minutes, count(*)::int AS n FROM duel_queue WHERE matched_competition_id IS NULL GROUP BY minutes');
    const waitingByLength = Object.fromEntries(counts.map((r) => [r.minutes, r.n]));
    if (!row) return res.json({ queued: false, waitingByLength });
    if (row.matched_competition_id) {
      await one('DELETE FROM duel_queue WHERE user_id = $1 RETURNING user_id', [me]);
      return res.json({ matched: true, id: row.matched_competition_id, opponent: row.opponent });
    }
    if (Date.now() - new Date(row.queued_at) >= BOT_AFTER_MS && req.query.bots !== '0') {
      const m = await pairWithBot(me, row.minutes);
      if (m) return res.json(m);
    }
    res.json({ queued: true, minutes: row.minutes, since: row.queued_at, waitingByLength });
  }));

  app.delete('/api/duels/queue', requireAuth, wrap(async (req, res) => {
    await one('DELETE FROM duel_queue WHERE user_id = $1 AND matched_competition_id IS NULL RETURNING user_id', [req.auth.userId]);
    res.json({ ok: true });
  }));

  app.post('/api/duels/bot', requireAuth, wrap(async (req, res) => {
    const minutes = LENGTHS[Number(req.body?.hours)];
    if (!minutes) return res.status(400).json({ error: 'bad_duration' });
    if (await overLimit(req.auth.userId)) return res.status(429).json({ error: 'duel_limit', limit: MATCH_DAILY_LIMIT });
    const m = await pairWithBot(req.auth.userId, minutes);
    if (!m) return res.status(503).json({ error: 'no_bots' });
    res.status(201).json(m);
  }));

  app.get('/api/players/search', requireAuth, wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().replace(/^@/, '').slice(0, 32);
    const me = req.auth.userId;
    const base = `SELECT p.username, p.full_name, p.avatar_url, p.is_bot,
                         (o.last_seen > timezone('utc', now()) - interval '2 minutes') AS online,
                         (dq.user_id IS NOT NULL AND dq.matched_competition_id IS NULL) AS waiting
                    FROM profiles p JOIN users u ON u.id = p.id
                    LEFT JOIN online_users o ON o.user_id = p.id
                    LEFT JOIN duel_queue dq ON dq.user_id = p.id
                   WHERE u.deleted_at IS NULL AND NOT u.is_admin AND p.id <> $1 AND p.username IS NOT NULL`;
    let rows;
    if (!q) {
      rows = await many(`${base} AND (p.is_bot OR dq.user_id IS NOT NULL OR o.last_seen > timezone('utc', now()) - interval '2 minutes')
                          ORDER BY waiting DESC, online DESC, p.is_bot, p.username LIMIT 8`, [me]);
    } else {
      if (!/^[A-Za-z0-9_.-]+$/.test(q)) return res.json([]);
      rows = await many(`${base} AND (p.username ILIKE $2 || '%' OR p.full_name ILIKE '%' || $2 || '%')
                          ORDER BY (p.username ILIKE $2 || '%') DESC, waiting DESC, online DESC, p.username LIMIT 8`, [me, q]);
    }
    res.json(rows.map((r) => ({ ...r, online: !!r.online, waiting: !!r.waiting })));
  }));
}

// ---- bots trade ---------------------------------------------------------------------
// Simple, disclosed styles. Each tick (60 s) every bot in a running duel may trade
// BTC or ETH through placeOrder - the same engine, prices and limits as a person.
const STYLE = { atlas_bot: 'trend', nova_bot: 'contrarian', quill_bot: 'careful' };
const last = new Map();                                    // symbol -> price at the previous tick

export async function botTick() {
  const entries = await many(
    `SELECT c.id AS comp, p.id AS uid, p.username, w.cash,
            (SELECT json_object_agg(h.symbol, h.quantity) FROM competition_holdings h WHERE h.entry_id = e.id) AS holdings
       FROM competitions c
       JOIN competition_entries e ON e.competition_id = c.id
       JOIN profiles p ON p.id = e.user_id AND p.is_bot
       JOIN competition_wallets w ON w.entry_id = e.id
      WHERE c.format = 'DUEL' AND c.status = 'RUNNING' AND c.ends_at > now()`);
  if (!entries.length) return 0;
  const comp = await loadComp(entries[0].comp);
  const px = await pricesFor(comp, ['BTC', 'ETH']);
  const move = {};
  for (const s of ['BTC', 'ETH']) {
    const p = px.get(s)?.price;
    if (p == null) continue;
    move[s] = last.has(s) ? (p - last.get(s)) / last.get(s) : 0;
    last.set(s, p);
  }
  let n = 0;
  for (const e of entries) {
    const style = STYLE[e.username] || 'careful';
    const cash = Number(e.cash);
    const held = e.holdings || {};
    // Opening position in the first minute, so a bot is in the race from the start.
    if (!Object.keys(held).length && cash >= 9999) {
      const [s, share] = style === 'trend' ? ['BTC', 0.4] : style === 'contrarian' ? ['ETH', 0.3] : ['BTC', 0.2];
      const p = px.get(s)?.price;
      if (p) {
        const r = await placeOrder({ competitionId: e.comp, userId: e.uid, sessionId: null, ip: null,
                                     symbol: s, side: 'BUY', quantity: Number(((cash * share) / p).toFixed(6)), orderType: 'MARKET' });
        if (r.ok) n++;
      }
      continue;
    }
    for (const s of Object.keys(move)) {
      const p = px.get(s).price;
      const m = move[s];
      let side = null;
      if (style === 'trend') side = m > 0.0001 ? 'BUY' : m < -0.0001 ? 'SELL' : null;
      else if (style === 'contrarian') side = m < -0.0001 ? 'BUY' : m > 0.0001 ? 'SELL' : null;
      else side = Math.random() < 0.15 ? (Number(held[s] || 0) > 0 && Math.random() < 0.5 ? 'SELL' : 'BUY') : null;
      if (!side) continue;
      const qty = side === 'BUY'
        ? Math.min(cash * (style === 'careful' ? 0.1 : 0.25), cash - 1) / p
        : Number(held[s] || 0) * (style === 'careful' ? 0.5 : 1);
      if (!(qty > 0) || (side === 'BUY' && qty * p < 50)) continue;
      const r = await placeOrder({ competitionId: e.comp, userId: e.uid, sessionId: null, ip: null,
                                   symbol: s, side, quantity: Number(qty.toFixed(6)), orderType: 'MARKET' });
      if (r.ok) n++;
    }
  }
  return n;
}
