// Competition formats (010): the list with private duels, the race chart,
// quotes and charts at the competition clock, and player-created duels.

import { many, one, tx } from '../lib/db.js';
import { audit, AUDIT } from '../lib/audit.js';
import { publish } from '../lib/realtime.js';
import { clockFor, replaySpeed, pricesFor, loadComp } from '../lib/compclock.js';

const LIST_COLS = `c.id, c.name, c.description, c.starts_at, c.ends_at,
  c.starting_balance, c.status, c.format, c.visibility, c.max_participants,
  c.replay_from, c.replay_to, c.replay_label, c.allowed_symbols,
  c.series, c.entry_fee, c.guaranteed_pot, c.settled_at,
  (SELECT username FROM profiles WHERE id = c.created_by)      AS created_by_name,
  (SELECT username FROM profiles WHERE id = c.invited_user_id) AS invited_name,
  (SELECT count(*)::int FROM competition_entries e WHERE e.competition_id = c.id) AS entrants`;

/** Decorate a row with the clock fields the UI needs. */
function withClock(c) {
  if (c.format !== 'REPLAY') return c;
  return { ...c, clock: clockFor(c).toISOString(), speed: replaySpeed(c) };
}

/** A private competition is visible only to its two players. */
function canSee(c, auth) {
  if (c.visibility !== 'PRIVATE') return true;
  return !!auth && (auth.userId === c.created_by || auth.userId === c.invited_user_id);
}

export function mountFormats(app, { requireAuth, optionalAuth, wrap }) {
  // Public competitions for everyone; private duels only for their players.
  app.get('/api/competitions', optionalAuth, wrap(async (req, res) => {
    const uid = req.auth?.userId ?? null;
    const rows = await many(
      `SELECT ${LIST_COLS}, (c.invited_user_id = $1) AS invited_me,
              EXISTS (SELECT 1 FROM competition_entries e
                       WHERE e.competition_id = c.id AND e.user_id = $1) AS entered
         FROM competitions c
        WHERE c.status <> 'DRAFT'
          AND (c.visibility = 'PUBLIC'
               OR ($1::uuid IS NOT NULL AND $1 IN (c.created_by, c.invited_user_id)))
        ORDER BY (c.status = 'CLOSED'), c.ends_at ASC`, [uid]);
    res.json(rows.map(withClock));
  }));

  // One competition, with its clock. 404 for a private one you are not in,
  // the same answer as a missing one, so ids cannot be probed.
  app.get('/api/competitions/:id', optionalAuth, wrap(async (req, res) => {
    const c = await loadComp(req.params.id);
    if (!c || c.status === 'DRAFT' || !canSee(c, req.auth))
      return res.status(404).json({ error: 'not_found' });
    res.json(withClock(c));
  }));

  // The race: each top trader's return over time, from the snapshots the job has written every
  // minute since the start.
  app.get('/api/competitions/:id/race', optionalAuth, wrap(async (req, res) => {
    const c = await loadComp(req.params.id);
    if (!c || !canSee(c, req.auth)) return res.status(404).json({ error: 'not_found' });
    const top = Math.min(Math.max(Number(req.query.top) || 5, 1), 10);

    const span = await one(
      `SELECT min(taken_at) AS a, max(taken_at) AS b
         FROM leaderboard_snapshots WHERE competition_id = $1`, [c.id]);
    if (!span?.a) return res.json({ series: [], clock: withClock(c).clock ?? null });
    const secs = Math.max(60, Math.ceil(
      (new Date(span.b) - new Date(span.a)) / 1000 / 150));

    // Top N by the latest snapshot, plus the caller, so you can always see
    // your own line against the leaders.
    const rows = await many(
      `WITH latest AS (
         SELECT entry_id, rank FROM leaderboard_snapshots
          WHERE competition_id = $1 AND taken_at = $2),
       pick AS (
         SELECT l.entry_id, l.rank FROM latest l WHERE l.rank <= $3
         UNION
         SELECT l.entry_id, l.rank FROM latest l
           JOIN competition_entries e ON e.id = l.entry_id
          WHERE $4::uuid IS NOT NULL AND e.user_id = $4)
       SELECT p.username, pk.rank AS current_rank,
              (e.user_id = $4) AS is_me,
              date_bin(make_interval(secs => $5), s.taken_at, $6::timestamptz) AS t,
              avg(s.return_pct) AS return_pct
         FROM leaderboard_snapshots s
         JOIN pick pk ON pk.entry_id = s.entry_id
         JOIN competition_entries e ON e.id = s.entry_id
         JOIN profiles p ON p.id = e.user_id
        WHERE s.competition_id = $1
        GROUP BY p.username, pk.rank, e.user_id, t
        ORDER BY pk.rank, t`,
      [c.id, span.b, top, req.auth?.userId ?? null, secs, span.a]);

    const byUser = new Map();
    for (const r of rows) {
      if (!byUser.has(r.username))
        byUser.set(r.username, { username: r.username, rank: r.current_rank,
                                 isMe: !!r.is_me, points: [] });
      byUser.get(r.username).points.push({
        t: new Date(r.t).getTime(), r: Math.round(Number(r.return_pct) * 100) / 100 });
    }
    res.json({ series: [...byUser.values()], stepSeconds: secs });
  }));

  // Prices for this competition at its clock. For a Crash Cup these are the
  // replayed market's prices, plus the change since the replay began.
  app.get('/api/competitions/:id/quotes', optionalAuth, wrap(async (req, res) => {
    const c = await loadComp(req.params.id);
    if (!c || !canSee(c, req.auth)) return res.status(404).json({ error: 'not_found' });
    const syms = c.allowed_symbols?.length ? c.allowed_symbols : null;
    const now = await pricesFor(c, syms);

    let base = new Map();
    if (c.format === 'REPLAY') {
      // The first open of the replay window: "change since the replay began".
      const start = await many(
        `SELECT DISTINCT ON (a.symbol) a.symbol, c.open
           FROM asset_candles c JOIN assets a ON a.id = c.asset_id
          WHERE c.resolution = '5min' AND c.bucket >= $1
            AND c.bucket < $1::timestamptz + interval '1 day'
          ORDER BY a.symbol, c.bucket ASC`, [c.replay_from]);
      base = new Map(start.map((r) => [r.symbol, Number(r.open)]));
    }
    const names = new Map((await many(
      `SELECT symbol, name, type, change_24h_percent FROM assets`))
      .map((r) => [r.symbol, r]));
    // Live formats: the ordinary 24h change.
    if (c.format !== 'REPLAY') {
      for (const [s, r] of names) {
        if (r.change_24h_percent !== null) base.set(s, null);
      }
    }

    const quotes = [...now.entries()]
      .filter(([s]) => c.format !== 'REPLAY' || base.has(s))
      .map(([symbol, q]) => ({
        symbol, name: names.get(symbol)?.name, type: names.get(symbol)?.type,
        price: q.price, asof: q.asof,
        change_pct: c.format === 'REPLAY'
          ? ((q.price - base.get(symbol)) / base.get(symbol)) * 100
          : (names.get(symbol)?.change_24h_percent == null
              ? null : Number(names.get(symbol).change_24h_percent)),
      }))
      .sort((a, b) => (a.type || '').localeCompare(b.type || '') || a.symbol.localeCompare(b.symbol));
    res.json({ clock: clockFor(c).toISOString(), format: c.format, quotes });
  }));

  // Crash Cup chart: candles from the start of the replay window up to the competition clock, and
  // not one candle past it. 30-minute buckets keep a week-long window to ~340 points.
  app.get('/api/competitions/:id/chart/:symbol', optionalAuth, wrap(async (req, res) => {
    const c = await loadComp(req.params.id);
    if (!c || !canSee(c, req.auth)) return res.status(404).json({ error: 'not_found' });
    if (c.format !== 'REPLAY') return res.status(400).json({ error: 'not_a_replay' });
    const clock = clockFor(c);
    const rows = await many(
      `SELECT date_bin('30 minutes', c.bucket, '2000-01-01'::timestamptz) AS t,
              (array_agg(c.open  ORDER BY c.bucket))[1]      AS open,
              max(c.high) AS high, min(c.low) AS low,
              (array_agg(c.close ORDER BY c.bucket DESC))[1] AS close,
              sum(c.volume) AS volume
         FROM asset_candles c JOIN assets a ON a.id = c.asset_id
        WHERE a.symbol = $1 AND c.resolution = '5min'
          AND c.bucket >= $2 AND c.bucket + interval '5 minutes' <= $3
        GROUP BY 1 ORDER BY 1`,
      [String(req.params.symbol).toUpperCase(), c.replay_from, clock]);
    res.json({
      symbol: String(req.params.symbol).toUpperCase(), clock: clock.toISOString(),
      resolution: '30min', source: 'exchange (replay)', points: rows.length,
      ohlcv: rows.map((r) => ({
        time: new Date(r.t).toISOString(), timestamp: new Date(r.t).getTime(),
        open: Number(r.open), high: Number(r.high), low: Number(r.low),
        close: Number(r.close), volume: r.volume === null ? null : Number(r.volume),
      })),
    });
  }));

  // The play page's live feed: fills and joins in this competition, newest first.
  app.get('/api/competitions/:id/feed', optionalAuth, wrap(async (req, res) => {
    const c = await loadComp(req.params.id);
    if (!c || !canSee(c, req.auth)) return res.status(404).json({ error: 'not_found' });
    const uid = req.auth?.userId ?? null;
    const fills = await many(
      `SELECT 'fill' AS kind, p.username, (e.user_id = $2) AS is_me, o.symbol, o.side,
              o.quantity, o.fill_price, o.filled_at AS at
         FROM competition_orders o
         JOIN competition_entries e ON e.id = o.entry_id
         JOIN profiles p ON p.id = e.user_id
        WHERE e.competition_id = $1 AND o.status = 'FILLED'
        ORDER BY o.filled_at DESC LIMIT 30`, [c.id, uid]);
    const joins = await many(
      `SELECT 'join' AS kind, p.username, (e.user_id = $2) AS is_me, e.joined_at AS at
         FROM competition_entries e JOIN profiles p ON p.id = e.user_id
        WHERE e.competition_id = $1
        ORDER BY e.joined_at DESC LIMIT 15`, [c.id, uid]);
    const items = [...fills, ...joins]
      .map((r) => ({ ...r, is_me: !!r.is_me,
        notional: r.kind === 'fill' ? Number(r.quantity) * Number(r.fill_price) : null }))
      .sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 30);
    res.json({ items });
  }));

  // ---- duels ---------------------------------------------------------------
  // A player challenges one other player.
  const DUEL_HOURS = [0.25, 1, 24, 72];   // 15 min, 1 hour, 1 day, 3 days (the 1-week duel was dropped 2026-10-23)
  const DUEL_DAILY_LIMIT = 5;

  // The Compete page's "Your record": counts from final ranks, plus the duels you have played, so
  // the page can show a head-to-head per rival.
  app.get('/api/me/compete-record', requireAuth, wrap(async (req, res) => {
    const uid = req.auth.userId;
    const totals = await one(
      `SELECT count(*)::int AS entered,
              count(*) FILTER (WHERE c.format = 'DUEL' AND c.status = 'CLOSED'
                                 AND e.final_rank = 1 AND n.n = 2)::int AS duel_wins,
              count(*) FILTER (WHERE c.format = 'DUEL' AND c.status = 'CLOSED'
                                 AND e.final_rank = 2)::int AS duel_losses,
              count(*) FILTER (WHERE c.format = 'SPRINT' AND c.status = 'CLOSED'
                                 AND e.final_rank = 1)::int AS sprint_wins,
              min(e.final_rank) FILTER (WHERE c.format = 'CLASSIC'
                                          AND c.status = 'CLOSED')::int AS best_league,
              (SELECT coalesce(sum(po.amount), 0) FROM competition_payouts po
                 JOIN competition_entries x ON x.id = po.entry_id
                WHERE x.user_id = $1) AS credits_won
         FROM competition_entries e
         JOIN competitions c ON c.id = e.competition_id
         CROSS JOIN LATERAL (SELECT count(*) AS n FROM competition_entries y
                              WHERE y.competition_id = c.id) n
        WHERE e.user_id = $1`, [uid]);
    const duels = await many(
      `SELECT c.id, c.status, c.ends_at, e.final_rank,
              (SELECT username FROM profiles WHERE id = CASE WHEN c.created_by = $1
                 THEN c.invited_user_id ELSE c.created_by END) AS opponent
         FROM competition_entries e
         JOIN competitions c ON c.id = e.competition_id
        WHERE e.user_id = $1 AND c.format = 'DUEL'
        ORDER BY c.ends_at DESC LIMIT 30`, [uid]);
    res.json({ ...totals, credits_won: Number(totals.credits_won), duels });
  }));

  app.post('/api/duels', requireAuth, wrap(async (req, res) => {
    const b = req.body || {};
    const hours = Number(b.hours);
    if (!DUEL_HOURS.includes(hours))
      return res.status(400).json({ error: 'bad_duration', allowed: DUEL_HOURS });
    const opponentName = String(b.opponent || '').trim().replace(/^@/, '');
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(opponentName))
      return res.status(400).json({ error: 'bad_opponent' });

    const me = await one(`SELECT username FROM profiles WHERE id = $1`, [req.auth.userId]);
    const opp = await one(
      `SELECT p.id, p.username, p.is_bot FROM profiles p JOIN users u ON u.id = p.id
        WHERE lower(p.username) = lower($1) AND u.deleted_at IS NULL`, [opponentName]);
    // Same answer for "no such user" and "that is you", so the endpoint cannot be used to enumerate
    // usernames any faster than the profile pages already allow.
    if (!opp || opp.id === req.auth.userId)
      return res.status(404).json({ error: 'opponent_not_found' });

    const recent = await one(
      `SELECT count(*)::int AS n FROM competitions
        WHERE created_by = $1 AND format = 'DUEL'
          AND created_at > now() - interval '24 hours'`, [req.auth.userId]);
    if (recent.n >= DUEL_DAILY_LIMIT)
      return res.status(429).json({ error: 'duel_limit', limit: DUEL_DAILY_LIMIT });

    const out = await tx(async (client) => {
      const c = (await client.query(
        `INSERT INTO competitions
           (name, description, starts_at, ends_at, starting_balance, status,
            created_by, format, visibility, invited_user_id, max_participants)
         VALUES ($1, $2, now(), now() + make_interval(mins => $3), 10000,
                 'RUNNING', $4, 'DUEL', 'PRIVATE', $5, 2)
         RETURNING id, ends_at`,
        [`${me.username} vs ${opp.username}`,
         `A ${hours < 1 ? `${Math.round(hours * 60)}-minute` : hours === 1 ? '1-hour' : hours / 24 + '-day'} duel. Same $10,000, same prices. Best return wins.`,
         Math.round(hours * 60), req.auth.userId, opp.id])).rows[0];
      // The challenger is in from the start; the opponent joins by accepting.
      const e = (await client.query(
        `INSERT INTO competition_entries (competition_id, user_id)
         VALUES ($1, $2) RETURNING id`, [c.id, req.auth.userId])).rows[0];
      await client.query(
        `INSERT INTO competition_wallets (entry_id, cash) VALUES ($1, 10000)`, [e.id]);
      if (opp.is_bot) {          // practice bots accept at once (migration 017; they never win credits)
        const b = (await client.query(
          `INSERT INTO competition_entries (competition_id, user_id) VALUES ($1, $2) RETURNING id`, [c.id, opp.id])).rows[0];
        await client.query(`INSERT INTO competition_wallets (entry_id, cash) VALUES ($1, 10000)`, [b.id]);
      }
      return c;
    });

    await audit(AUDIT.COMPETITION_DUEL, {
      severity: 'low', userId: req.auth.userId, sessionId: req.auth.sessionId,
      ip: req.clientIp, subject: `competition:${out.id}`,
      detail: { opponent: opp.id, hours },
    });
    publish(`user:${opp.id}`, 'duel_invite',
      { competitionId: out.id, from: me.username, hours });
    res.status(201).json({ id: out.id, ends_at: out.ends_at, opponent: opp.username });
  }));
}
