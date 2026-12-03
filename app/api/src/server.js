// Plutus lab API. Replaces Supabase auth, RLS, PostgREST and Realtime.

import express from 'express';
import { config } from './lib/config.js';
import { pool, many, one } from './lib/db.js';
import { login, register, requireAuth, requireAdmin, optionalAuth } from './lib/auth.js';
import { rotateRefreshToken, revokeSession } from './lib/tokens.js';
import { audit, AUDIT } from './lib/audit.js';
import { placeOrder } from './lib/orders.js';
import { placeMainOrder, portfolioFor } from './lib/mainOrders.js';
import { attachRealtime, publish } from './lib/realtime.js';
import { startSnapshotJob } from './lib/snapshots.js';
import { startCompScheduler } from './lib/compScheduler.js';
import * as scope from './lib/scope.js';
import { performanceFor, STARTING_BALANCE } from './lib/performance.js';
import { SCOPES, createKey, listKeys, revokeKey, requireApiKey } from './lib/apikeys.js';
import { mountSocial } from './routes/social.js';
import { mountStorage } from './routes/storage.js';
import { mountCompetitions } from './routes/competitions.js';
import { mountPrizes } from './routes/prizes.js';
import { mountCharts } from './routes/charts.js';
import { mountFormats } from './routes/formats.js';
import { mountInternal } from './routes/internal.js';
import { mountResponderConsole, mountSocStream } from './routes/responderConsole.js';
import { mountMatchmaking } from './routes/matchmaking.js';
import { mountHub } from './routes/hub.js';
import { mountAccount } from './routes/account.js';
import { mountHelp } from './routes/help.js';
import { loadComp, pricesFor } from './lib/compclock.js';
import { grantSignupCredits } from './lib/credits.js';
import { isPublic, isLabOnlyEmail, claimInvite, releaseInvite, recordInviteUse } from './lib/invites.js';
import { checkLoginAllowed, recordFailure, recordSuccess, sleep } from './lib/ratelimit.js';
import { startPriceJob, refreshPrices } from './lib/prices.js';

const app = express();
app.use(express.json({ limit: '256kb' }));

// The API sits behind nginx, so req.ip must come from the forwarded header. Otherwise every
// audit event records the proxy's address and per-IP detection sees a single client.
app.set('trust proxy', process.env.TRUSTED_PROXY || '10.20.10.10');

app.use((req, _res, next) => {
  req.clientIp = req.ip;
  req.ua = req.get('user-agent') || null;
  next();
});

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    console.error('[api] %s %s -> %s', req.method, req.originalUrl, err.message);
    // Never return err.message: it leaks SQL, column names and table shapes.
    res.status(500).json({ error: 'internal_error' });
  });

// The responder's enforcement point (and the rule that mon-01 may
// call nothing else) - mounted before every other route.
mountInternal(app, wrap);

app.get('/api/health', wrap(async (_req, res) => {
  const r = await one('SELECT now() AS at, current_user AS role');
  res.json({ ok: true, at: r.at, db_role: r.role });
}));

// ---- auth -----------------------------------------------------------------

app.post('/api/auth/register', wrap(async (req, res) => {
  const { email, password, username } = req.body || {};
  if (!email || !password || password.length < 10)
    return res.status(400).json({ error: 'email and a 10+ character password required' });
  // On the public link, an invite code is needed (lib/invites.js). Seeded-test
  // style addresses are refused there too, so nobody can make a look-alike.
  let invite = null;
  if (isPublic(req)) {
    if (isLabOnlyEmail(email)) return res.status(409).json({ error: 'unavailable' });
    invite = await claimInvite(req.body?.invite);
    if (!invite) return res.status(403).json({ error: 'invite_required' });
  }
  const out = await register({ email, password, username,
                               ip: req.clientIp, userAgent: req.ua });
  // Same response whether the address was taken or the account was created,
  // so registration is not an account-enumeration oracle.
  if (!out.ok) { await releaseInvite(invite); return res.status(409).json({ error: 'unavailable' }); }
  await recordInviteUse(invite, out.userId);

  // Welcome credits, so a new account can enter a competition immediately rather than staring at a
  // locked feature.
  if (out.userId) await grantSignupCredits(out.userId);

  res.status(201).json({ access: out.access, refresh: out.refresh });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'email and password required' });

  // The sign-in page offers "Email or Username", so accept both.
  let identifier = email;
  if (!identifier.includes('@')) {
    const byName = await one(
      `SELECT u.email FROM profiles p JOIN users u ON u.id = p.id
        WHERE p.username = $1`, [identifier]);
    // A missing username falls through with the value unchanged rather than returning early, so an
    // unknown username costs the same time and gives the same answer as a wrong password.
    if (byName) identifier = byName.email;
  }

  // The seeded lab accounts sign in only from inside the lab: their demo
  // passwords are in the test scripts. Same answer as a wrong password.
  if (isPublic(req) && isLabOnlyEmail(identifier)) {
    await sleep(60);
    return res.status(401).json({ error: 'invalid_credentials' });
  }

  // Throttle BEFORE spending ~50ms on Argon2.
  const gate = checkLoginAllowed({ ip: req.clientIp, email: identifier });
  if (!gate.allowed) {
    res.set('Retry-After', String(gate.retryAfterSec));
    return res.status(429).json({ error: 'too_many_attempts',
                                  retry_after_seconds: gate.retryAfterSec });
  }
  // Applied to every attempt on a hammered account, success included, so
  // response time never reveals whether a guess was right.
  await sleep(gate.delayMs);

  const out = await login({ email: identifier, password,
                            ip: req.clientIp, userAgent: req.ua });
  // Locked after a takeover (R9 lock_account): the password was right, so this
  // is not a failed guess and does not count toward the throttle.
  if (!out.ok && out.reason === 'password_reset_required') {
    return res.status(403).json({ error: 'password_reset_required' });
  }
  if (!out.ok) {
    await recordFailure({ ip: req.clientIp, email: identifier, req });
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  recordSuccess({ email: identifier });
  res.json({ access: out.access, refresh: out.refresh });
}));

app.post('/api/auth/refresh', wrap(async (req, res) => {
  const { refresh } = req.body || {};
  if (!refresh) return res.status(400).json({ error: 'refresh required' });
  const out = await rotateRefreshToken(refresh, { ip: req.clientIp });
  if (!out.ok) return res.status(401).json({ error: out.reason });
  res.json({ access: out.access, refresh: out.refresh });
}));

app.post('/api/auth/logout', requireAuth, wrap(async (req, res) => {
  await revokeSession(req.auth.sessionId, 'user', { ip: req.clientIp });
  res.json({ ok: true });
}));

app.get('/api/me', requireAuth, wrap(async (req, res) => {
  res.json(await scope.ownProfile(req.auth.userId));
}));

app.get('/api/me/sessions', requireAuth, wrap(async (req, res) => {
  const rows = await many(
    `SELECT id, created_at, last_seen_at, expires_at, revoked_at, revoked_reason,
            ip, user_agent, (id = $2) AS current
       FROM user_sessions WHERE user_id = $1
      ORDER BY last_seen_at DESC LIMIT 50`,
    [req.auth.userId, req.auth.sessionId]
  );
  res.json(rows);
}));

app.delete('/api/me/sessions/:id', requireAuth, wrap(async (req, res) => {
  // Scoped at the QUERY, not just the route: the UPDATE carries user_id, so a session id belonging
  // to someone else matches no row.
  const row = await one(
    `UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'user'
      WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
      RETURNING id`,
    [req.params.id, req.auth.userId]
  );
  if (!row) {
    await scope.denied(req, `session:${req.params.id}`, { action: 'revoke' });
    return res.status(404).json({ error: 'not_found' });
  }
  res.json({ ok: true });
}));

app.get('/api/me/logins', requireAuth, wrap(async (req, res) => {
  res.json(await many(
    `SELECT succeeded, failure, ip, user_agent, created_at
       FROM login_history WHERE user_id = $1
      ORDER BY created_at DESC LIMIT 50`,
    [req.auth.userId]
  ));
}));

// ---- portfolio: owner-only ----------------------------------------------

app.get('/api/me/positions', requireAuth, wrap(async (req, res) => {
  res.json(await scope.positionsForUser(req.auth.userId));
}));

app.get('/api/me/orders', requireAuth, wrap(async (req, res) => {
  // ?limit= up to 1000: the client replays the whole ledger for per-sell P&L
  const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 100));
  res.json(await scope.ordersForUser(req.auth.userId, limit));
}));

app.get('/api/me/watchlist', requireAuth, wrap(async (req, res) => {
  res.json(await scope.watchlistFor(req.auth.userId));
}));

/**
 * Another user's positions. This route exists ONLY so the access test has
 * something to fail against: "alice cannot read bob's positions".
 *
 * Against the live Supabase build the equivalent query succeeds, because
 * orders and trades are SELECT USING (true) to public. Here it is a 403 and
 * an authz.denied audit event - which is also the IDOR tripwire.
 */
app.get('/api/users/:username/positions', requireAuth, wrap(async (req, res) => {
  const target = await scope.publicProfile(req.params.username);
  if (!target) return res.status(404).json({ error: 'not_found' });
  const me = await scope.ownProfile(req.auth.userId);
  if (me.username !== req.params.username) {
    await scope.denied(req, `positions:${req.params.username}`,
                       { note: 'cross-user portfolio read' });
    return res.status(403).json({ error: 'forbidden' });
  }
  res.json(await scope.positionsForUser(req.auth.userId));
}));

// ---- public / social -------------------------------------------------------

app.get('/api/markets', wrap(async (_req, res) => {
  // updated_at and age_seconds ship with every row on purpose.
  const rows = await many(
    `SELECT a.symbol, a.name, a.price, a.change_24h_percent, a.market_cap_usd, a.type,
            a.updated_at,
            EXTRACT(EPOCH FROM (now() - a.updated_at))::int AS age_seconds,
            (SELECT array_agg(t.close ORDER BY t.bucket)
               FROM (SELECT c.bucket, c.close FROM asset_candles c
                      WHERE c.asset_id = a.id AND c.resolution = 'hour'
                      ORDER BY c.bucket DESC LIMIT 24) t) AS sparkline,
            -- v3 Markets "Last 7 days": every hourly close in the window (crypto 168,
            -- a stock its ~38 trading hours), thinned below to <= 48 points.
            (SELECT array_agg(c.close ORDER BY c.bucket) FROM asset_candles c
              WHERE c.asset_id = a.id AND c.resolution = 'hour'
                AND c.bucket > now() - interval '7 days') AS spark7,
            -- "Volume 24h" in dollars: crypto trades around the clock, so the last
            -- 24 hourly candles; a stock's is its last session's daily candle.
            CASE WHEN a.type = 'crypto' THEN
              (SELECT sum(c.close * c.volume) FROM asset_candles c
                WHERE c.asset_id = a.id AND c.resolution = 'hour' AND c.bucket > now() - interval '24 hours')
            ELSE
              (SELECT c.close * c.volume FROM asset_candles c
                WHERE c.asset_id = a.id AND c.resolution = 'day' AND c.volume > 0
                ORDER BY c.bucket DESC LIMIT 1)
            END AS volume_usd_24h
       FROM assets a ORDER BY a.type, a.market_cap_usd DESC NULLS LAST`);
  for (const r of rows) {
    const pts = (r.sparkline || []).map(Number).filter(Number.isFinite);
    const live = Number(r.price);
    if (pts.length && Number.isFinite(live)) pts.push(live);
    r.sparkline = pts.length >= 2 ? pts : null;
    const w = (r.spark7 || []).map(Number).filter(Number.isFinite);
    const step = Math.max(1, Math.ceil(w.length / 47));
    const thin = w.filter((_, i) => i % step === 0);
    if (thin.length && Number.isFinite(live)) thin.push(live);
    r.spark7 = thin.length >= 2 ? thin : null;
    r.volume_usd_24h = r.volume_usd_24h == null ? null : Number(r.volume_usd_24h);
  }
  res.json(rows);
}));

app.get('/api/markets/:symbol/history', wrap(async (req, res) => {
  res.json(await many(
    `SELECT h.price, h.created_at FROM asset_price_history h
       JOIN assets a ON a.id = h.asset_id
      WHERE a.symbol = $1 ORDER BY h.created_at ASC`,
    [req.params.symbol.toUpperCase()]));
}));

app.get('/api/tape', wrap(async (req, res) => {
  // Optional ?symbol=BTC. Validated to the asset-symbol shape so the value
  // reaching the (parameterised) query is never arbitrary text.
  const raw = String(req.query.symbol || '').toUpperCase();
  const symbol = /^[A-Z0-9]{1,10}$/.test(raw) ? raw : null;
  res.json(await scope.publicTape(50, symbol));
}));
app.get('/api/feed', requireAuth, wrap(async (_req, res) => res.json(await scope.feed())));

app.get('/api/users/:username', wrap(async (req, res) => {
  const p = await scope.publicProfile(req.params.username);
  if (!p) return res.status(404).json({ error: 'not_found' });
  res.json(p);   // explicit column list in scope.js - no phone_number here
}));

app.get('/api/groups', requireAuth, wrap(async (req, res) => {
  res.json(await scope.visibleGroups(req.auth.userId));
}));

app.get('/api/groups/:id/messages', requireAuth, wrap(async (req, res) => {
  // Route check gives the clean 403 and the audit event...
  if (!(await scope.isGroupMember(req.auth.userId, req.params.id))) {
    await scope.denied(req, `group:${req.params.id}`, { action: 'read_messages' });
    return res.status(403).json({ error: 'forbidden' });
  }
  // ...and the query is still scoped to that group id.
  res.json(await scope.groupMessages(req.params.id));
}));

app.get('/api/chat/:channel', requireAuth, wrap(async (req, res) => {
  res.json(await many(
    `SELECT m.id, m.message, m.created_at, p.username, p.avatar_url
       FROM community_messages m JOIN profiles p ON p.id = m.user_id
      WHERE m.channel = $1 ORDER BY m.created_at DESC LIMIT 100`,
    [req.params.channel]));
}));

// GET /api/competitions moved to routes/formats.js (010): the list now
// includes a signed-in player's private duels, so it needs optionalAuth.

// Force a price refresh now, and say what happened. Useful when a page looks
// stale and you need to know whether the providers are answering.
app.post('/api/markets/refresh', requireAuth, wrap(async (_req, res) => {
  res.json(await refreshPrices());
}));

app.get('/api/competitions/:id/leaderboard', wrap(async (req, res) => {
  // Rank_change: places gained (+) or lost (-) against the board as it stood an hour earlier (or the
  // first board, for a younger competition).
  res.json(await many(
    `WITH latest AS (
       SELECT max(taken_at) AS t FROM leaderboard_snapshots WHERE competition_id = $1),
     earlier AS (
       SELECT coalesce(
         (SELECT max(taken_at) FROM leaderboard_snapshots, latest
           WHERE competition_id = $1 AND taken_at <= latest.t - interval '1 hour'),
         (SELECT min(taken_at) FROM leaderboard_snapshots WHERE competition_id = $1)) AS t)
     SELECT s.rank, s.portfolio_value, s.return_pct, s.max_drawdown,
            s.trade_count, p.username,
            (prev.rank - s.rank) AS rank_change
       FROM leaderboard_snapshots s
       JOIN latest ON s.taken_at = latest.t
       CROSS JOIN earlier
       JOIN competition_entries e ON e.id = s.entry_id
       JOIN profiles p ON p.id = e.user_id
       LEFT JOIN leaderboard_snapshots prev
              ON prev.competition_id = $1 AND prev.entry_id = s.entry_id
             AND prev.taken_at = earlier.t
      WHERE s.competition_id = $1
      ORDER BY s.rank`,
    [req.params.id]));
}));

// ---- performance: risk-adjusted, not just win rate -------------------------

app.get('/api/me/performance', requireAuth, wrap(async (req, res) => {
  const p = await performanceFor(req.auth.userId, {
    benchmarkSymbol: (req.query.benchmark || 'BTC').toUpperCase(),
  });
  res.json(p);
}));

// The v3 frame's "Equity" figure: cash (start minus buys plus sells, at the fill price) plus
// holdings at today's price.
app.get('/api/me/equity', requireAuth, wrap(async (req, res) => {
  // Same arithmetic as the Portfolio page by construction: one function, one answer.
  const p = await portfolioFor(req.auth.userId);
  res.json({ equity: p.equity, cash: p.cash, holdings: p.invested });
}));

// Main-book paper trading (lib/mainOrders.js): the server fills, prices and
// checks every order. The browser wallet it replaces is gone.
app.post('/api/orders', requireAuth, wrap(async (req, res) => {
  const out = await placeMainOrder({ userId: req.auth.userId, sessionId: req.auth.sessionId, ip: req.clientIp, body: req.body });
  if (!out.ok) return res.status(out.status).json({ error: out.reason });
  publish(`user:${req.auth.userId}`, 'order_filled', { book: 'main', ...out });
  res.status(201).json(out);
}));

app.get('/api/me/portfolio', requireAuth, wrap(async (req, res) => {
  res.json(await portfolioFor(req.auth.userId));
}));

// The Portfolio page's "Competing in": open competitions I have entered, with my
// place and return from the latest leaderboard snapshot (null until the first one).
app.get('/api/me/competitions', requireAuth, wrap(async (req, res) => {
  res.json(await many(
    `SELECT c.id, c.name, c.format, c.visibility, c.status, c.starts_at, c.ends_at,
            (SELECT username FROM profiles
              WHERE id = CASE WHEN c.created_by = $1 THEN c.invited_user_id ELSE c.created_by END) AS opponent,
            (SELECT count(*)::int FROM competition_entries x WHERE x.competition_id = c.id) AS entrants,
            s.rank, s.return_pct
       FROM competition_entries e
       JOIN competitions c ON c.id = e.competition_id
       LEFT JOIN LATERAL (SELECT rank, return_pct FROM leaderboard_snapshots
                           WHERE competition_id = c.id AND entry_id = e.id
                           ORDER BY taken_at DESC LIMIT 1) s ON true
      WHERE e.user_id = $1 AND c.status NOT IN ('CLOSED', 'DRAFT')
      ORDER BY c.ends_at ASC
      LIMIT 6`, [req.auth.userId]));
}));

// ---- API keys: the user's own, read-only, rate limited ---------------------

app.get('/api/me/keys', requireAuth, wrap(async (req, res) => {
  res.json({ scopes: SCOPES, keys: await listKeys(req.auth.userId) });
}));

app.post('/api/me/keys', requireAuth, wrap(async (req, res) => {
  const { name, scopes, rateLimit } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  const out = await createKey(req.auth.userId, name,
                              Array.isArray(scopes) ? scopes : [],
                              Math.min(Number(rateLimit) || 60, 600));
  if (!out.ok) return res.status(400).json(out);
  // A new key is a way back in that outlives the session, so
  // it goes in the audit trail (run 1: the attacker's key left no record).
  await audit(AUDIT.APIKEY_CREATED, { severity: 'low', userId: req.auth.userId, sessionId: req.auth.sessionId,
    ip: req.clientIp, subject: out.prefix, detail: { name: String(name).slice(0, 60), scopes: out.scopes.join(',') } });
  // The plaintext appears here and never again.
  res.status(201).json({ ...out, note: 'Store this now. It is not recoverable.' });
}));

app.delete('/api/me/keys/:id', requireAuth, wrap(async (req, res) => {
  const ok = await revokeKey(req.auth.userId, req.params.id);
  if (!ok) {
    await scope.denied(req, `apikey:${req.params.id}`, { action: 'revoke' });
    return res.status(404).json({ error: 'not_found' });
  }
  res.json({ ok: true });
}));

// ---- the public API the keys are for ---------------------------------------
// Separate prefix so it is obvious which surface is key-authenticated, and
// So has a clean thing to point an attack at.

app.get('/v1/portfolio', requireApiKey('portfolio:read'), wrap(async (req, res) => {
  res.json({ positions: await scope.positionsForUser(req.apiKey.userId) });
}));

app.get('/v1/orders', requireApiKey('orders:read'), wrap(async (req, res) => {
  res.json({ orders: await scope.ordersForUser(req.apiKey.userId, 200) });
}));

app.get('/v1/watchlist', requireApiKey('watchlist:read'), wrap(async (req, res) => {
  res.json({ watchlist: await scope.watchlistFor(req.apiKey.userId) });
}));

// ---- data honesty ----------------------------------------------------------
// The roadmap is blunt about this: "Data honesty is what separates professional from student
// work." Investopedia runs 15-minute delayed data and says so plainly.

app.get('/api/status', wrap(async (_req, res) => {
  const freshness = await one(
    `SELECT max(created_at) AS newest, count(*) AS points FROM asset_price_history`);
  res.json({
    simulated: true,
    statement: 'All balances and trades are simulated. No real money is involved.',
    // Updated this used to describe the frozen fixture, which stopped being true when the feed handler
    // went live.
    priceData: {
      source: 'Coinbase (Kraken fallback) for crypto, Finnhub quotes and Yahoo candles for stocks, fetched by the lab feed handler',
      live: freshness.newest ? (Date.now() - new Date(freshness.newest)) < 5 * 60_000 : false,
      newest: freshness.newest,
      points: Number(freshness.points),
      note: 'Prices refresh about every 30 seconds while the feed runs. Chart candles are exchange-published OHLCV. Crash Cup competitions replay stored historical candles.',
    },
    generatedAt: new Date().toISOString(),
  });
}));

// ---- competition trading: the server owns the money and the price ---------

app.post('/api/competitions/:id/orders', requireAuth, wrap(async (req, res) => {
  const b = req.body || {};
  // Anything the client should not be sending is collected rather than ignored.
  const forbidden = ['price', 'fillPrice', 'fill_price', 'cash', 'balance',
                     'quantityHeld', 'holdings', 'priceSource', 'price_asof']
                    .filter((k) => k in b);

  const out = await placeOrder({
    competitionId: req.params.id,
    userId: req.auth.userId, sessionId: req.auth.sessionId, ip: req.clientIp,
    symbol: String(b.symbol || '').toUpperCase(),
    side: String(b.side || '').toUpperCase(),
    quantity: b.quantity,
    orderType: String(b.orderType || 'MARKET').toUpperCase(),
    limitPrice: b.limitPrice ?? null,
    clientSentFields: forbidden,
  });

  if (!out.ok) return res.status(out.reason === 'no_entry' ? 403 : 400).json(out);
  publish(`user:${req.auth.userId}`, 'order_filled', out);
  res.status(201).json(out);
}));

app.get('/api/competitions/:id/me', requireAuth, wrap(async (req, res) => {
  const entry = await one(
    `SELECT e.id, e.joined_at, e.disqualified, e.suspended_at, e.suspended_reason,
            w.cash
       FROM competition_entries e
       LEFT JOIN competition_wallets w ON w.entry_id = e.id
      WHERE e.competition_id = $1 AND e.user_id = $2`,
    [req.params.id, req.auth.userId]);
  if (!entry) return res.status(404).json({ error: 'no_entry' });
  // Priced at the competition clock (a Crash Cup's replayed moment, else
  // live), the same prices the order engine and the snapshots use.
  const comp = await loadComp(req.params.id);
  const px = await pricesFor(comp);
  const holdings = (await many(
    `SELECT symbol, quantity, avg_cost FROM competition_holdings
      WHERE entry_id = $1 ORDER BY symbol`, [entry.id]))
    .map((h) => ({ ...h, last_price: px.get(h.symbol)?.price ?? null }));
  const orders = await many(
    `SELECT id, symbol, side, quantity, status, reject_reason, fill_price,
            price_source, price_asof, submitted_at, filled_at
       FROM competition_orders WHERE entry_id = $1
      ORDER BY submitted_at DESC LIMIT 50`, [entry.id]);
  res.json({ entry, holdings, orders });
}));

// ---- admin: the console, separate from the per-user security page ---------

app.get('/api/admin/audit', requireAuth, requireAdmin, wrap(async (req, res) => {
  res.json(await many(
    `SELECT e.id, e.occurred_at, e.kind, e.severity, e.actor_ip, e.subject,
            e.detail, p.username
       FROM app_audit_events e
       LEFT JOIN profiles p ON p.id = e.actor_user_id
      WHERE ($1::text IS NULL OR e.severity = $1)
      ORDER BY e.occurred_at DESC LIMIT 200`,
    [req.query.severity || null]));
}));

app.get('/api/admin/sessions', requireAuth, requireAdmin, wrap(async (_req, res) => {
  res.json(await many(
    `SELECT s.id, s.created_at, s.last_seen_at, s.revoked_at, s.revoked_reason,
            s.ip, p.username
       FROM user_sessions s JOIN profiles p ON p.id = s.user_id
      ORDER BY s.last_seen_at DESC LIMIT 200`));
}));

// The enforcement point 's responder calls.
app.post('/api/admin/sessions/:id/revoke', requireAuth, requireAdmin,
  wrap(async (req, res) => {
    const ok = await revokeSession(req.params.id, 'responder', { ip: req.clientIp });
    await audit(AUDIT.RESPONDER_ACTION, {
      severity: 'high', userId: req.auth.userId, sessionId: req.auth.sessionId,
      ip: req.clientIp, subject: `session:${req.params.id}`,
      detail: { action: 'revoke_session', by: 'admin', succeeded: ok },
    });
    res.json({ ok });
  }));

app.post('/api/admin/entries/:id/suspend', requireAuth, requireAdmin,
  wrap(async (req, res) => {
    const row = await one(
      `UPDATE competition_entries
          SET suspended_at = now(), suspended_reason = $2
        WHERE id = $1 AND suspended_at IS NULL RETURNING id, user_id`,
      [req.params.id, req.body?.reason || 'responder']);
    await audit(AUDIT.RESPONDER_ACTION, {
      severity: 'high', userId: req.auth.userId, ip: req.clientIp,
      subject: `entry:${req.params.id}`,
      detail: { action: 'suspend_entry', succeeded: !!row },
    });
    res.json({ ok: !!row });
  }));

// Approve / reject the responder's waiting decisions, lift blocks.
mountResponderConsole(app, { requireAuth, requireAdmin, wrap });
// The SOC page's snapshot + live stream (same mon-01 door, admin only).
mountSocStream(app, { requireAuth, requireAdmin, wrap });
mountMatchmaking(app, { requireAuth, wrap });

// The write surface the front end needs, kept in its own module so this file stays readable.
mountSocial(app, { requireAuth, wrap });
mountHub(app, { requireAuth, wrap });
mountAccount(app, { requireAuth, wrap });
mountHelp(app, { requireAuth, requireAdmin, wrap });
mountStorage(app, { requireAuth, wrap });
mountCompetitions(app, { requireAuth, wrap });
mountPrizes(app, { requireAuth, requireAdmin, wrap });
mountCharts(app, { wrap });
mountFormats(app, { requireAuth, optionalAuth, wrap });

// Anything under /api that reached here matched no route.
app.use('/api', (req, res) => {
  console.warn('[api] unmatched %s %s', req.method, req.originalUrl);
  res.status(404).json({ error: 'no_such_route', path: req.originalUrl });
});

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`[api] listening on 0.0.0.0:${config.port}`);
});

const realtime = attachRealtime(server);
const snapshots = startSnapshotJob();
// Keeps the competition timetable full, starts and settles them. See the header.
const compsched = startCompScheduler();

// Prices are fetched HERE, on a schedule, not by the browser.
const priceJob = startPriceJob();

console.log('[api] realtime on /ws, snapshots + competition scheduler every 60s, prices every 90s');

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    realtime.stop(); snapshots.stop(); compsched.stop(); priceJob.stop();
    server.close(() => pool.end(() => process.exit(0)));
  });
}
