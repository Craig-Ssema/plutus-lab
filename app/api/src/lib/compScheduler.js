// Competition scheduler. Runs every minute: keeps upcoming competitions created,
// starts and ends them on time, and settles finished ones.

import { many, query } from './db.js';
import { settleCompetition } from '../routes/prizes.js';
import { botTick } from '../routes/matchmaking.js';

const H = 3600_000, D = 24 * H;
const CRYPTO = ['BTC', 'ETH', 'SOL', 'LINK', 'DOT', 'AVAX', 'ADA', 'DOGE'];
const STOCKS = ['AAPL', 'AMZN', 'GOOGL', 'JPM', 'META', 'MSFT', 'NVDA', 'TSLA'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const hhmm = (d) => d.toISOString().slice(11, 16);

// Replay weeks that have 5-minute candles for all eight coins (checked against
// the candle table). Rotated slot by slot.
const REPLAYS = [
  { from: '2022-05-07T00:00:00Z', to: '2022-05-14T00:00:00Z', short: 'LUNA week',
    label: 'LUNA and UST collapse, May 2022',
    blurb: 'the week TerraUSD lost its peg and LUNA went to zero' },
  { from: '2022-11-06T00:00:00Z', to: '2022-11-13T00:00:00Z', short: 'FTX week',
    label: 'FTX collapse, November 2022',
    blurb: 'the week FTX collapsed' },
];
const REPLAY_ANCHOR = Date.UTC(2026, 0, 1);   // slot 0; every 48h after it

/**
 * Each series: slot(now, k) gives the k-th slot from the current one
 * (k = 0 is the slot we are in or the next to start), and make(slot)
 * gives the row. `ahead` is how many slots exist at once.
 */
const Q = 15 * 60_000;
const SERIES = [
  {
    key: 'sprint-15m', ahead: [1, 2],      // The next two quarter-hours (added 2026-10-23)
    slot: (now, k) => new Date(Math.floor(now / Q) * Q + k * Q),
    make: (s) => ({
      name: `15-minute sprint ${hhmm(s)} UTC`, format: 'SPRINT',
      description: 'Fifteen minutes, Bitcoin and Ether only, $10,000 each. One idea, one result.',
      starts: s, ends: new Date(+s + Q), balance: 10000, symbols: ['BTC', 'ETH'],
      fee: 5, pot: 50,
    }),
  },
  // OFF (the operator: fewer games, only ones he can explain - duels and the 15-minute sprint stay).
  {
    key: 'sprint-hourly', off: true, ahead: [1, 2],   // never the hour already running
    slot: (now, k) => new Date(Math.floor(now / H) * H + k * H),
    make: (s) => ({
      name: `Sprint ${hhmm(s)} UTC`, format: 'SPRINT',
      description: 'One hour, Bitcoin and Ether only, $10,000 each. Quick decisions, quick result.',
      starts: s, ends: new Date(+s + H), balance: 10000, symbols: ['BTC', 'ETH'],
      fee: 10, pot: 100,
    }),
  },
  {
    key: 'crypto-daily', off: true, ahead: [0, 1],
    slot: (now, k) => new Date(Math.floor(now / D) * D + k * D),
    make: (s) => ({
      name: `Overnight crypto ${s.toISOString().slice(5, 10)}`, format: 'SPRINT',
      description: 'Twenty-four hours from midnight UTC, the eight coins, $10,000 each. Crypto never closes.',
      starts: s, ends: new Date(+s + D), balance: 10000, symbols: CRYPTO,
      fee: 25, pot: 500,
    }),
  },
  // 'stocks-weekly' (Opening bell, Monday open to Friday close) was dropped on
  // 2026-10-23 at the operator's request: week-long events were not wanted.
  {
    key: 'season-monthly', off: true, ahead: [0, 1],
    slot: (now, k) => { const d = new Date(now);
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1)); },
    make: (s) => ({
      name: `Season: ${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`, format: 'CLASSIC',
      description: 'The monthly league. Everything tradable, $100,000 each, free to enter. Prizes for the top places, the best risk-adjusted return and the best newcomer.',
      starts: s, ends: new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1)),
      balance: 100000, symbols: [], fee: 0, pot: 2500,
    }),
  },
  {
    key: 'replay-48h', off: true, ahead: [0, 1],
    slot: (now, k) => new Date(REPLAY_ANCHOR +
      (Math.floor((now - REPLAY_ANCHOR) / (2 * D)) + k) * 2 * D),
    make: (s) => {
      const r = REPLAYS[Math.round((s - REPLAY_ANCHOR) / (2 * D)) % REPLAYS.length];
      return {
        name: `Replay: ${r.short}`, format: 'REPLAY',
        description: `Trade ${r.blurb}, at 3.5x speed. The future is hidden: prices arrive only as the replay clock reaches them.`,
        starts: s, ends: new Date(+s + 2 * D), balance: 10000, symbols: CRYPTO,
        fee: 50, pot: 1500, replay: r,
      };
    },
  },
];

async function ensureSlots(now) {
  let made = 0;
  for (const se of SERIES) {
    if (se.off) continue;
    for (const k of se.ahead) {
      const slot = se.slot(now, k);
      const c = se.make(slot);
      if (c.ends <= now) continue;
      const r = await query(
        `INSERT INTO competitions
           (name, description, starts_at, ends_at, starting_balance, status,
            created_by, format, entry_fee, guaranteed_pot, allowed_symbols,
            replay_from, replay_to, replay_label, series, series_slot)
         SELECT $1, $2, $3, $4, $5, $6,
                (SELECT id FROM users WHERE is_admin ORDER BY created_at LIMIT 1),
                $7, $8, $9, $10, $11, $12, $13, $14, $15
          WHERE EXISTS (SELECT 1 FROM users WHERE is_admin)
         ON CONFLICT (series, series_slot) DO NOTHING`,
        [c.name, c.description, c.starts, c.ends, c.balance,
         c.starts <= now ? 'RUNNING' : 'OPEN',
         c.format, c.fee, c.pot, c.symbols,
         c.replay?.from ?? null, c.replay?.to ?? null, c.replay?.label ?? null,
         se.key, slot]);
      made += r.rowCount;
    }
  }
  return made;
}

const warned = new Set();
async function startDue() {
  const r = await query(
    `UPDATE competitions SET status = 'RUNNING'
      WHERE status = 'OPEN' AND starts_at <= now() AND ends_at > now()`);
  // A slot whose whole window passed while the API was down was never started and would stay OPEN
  // forever.
  await query(
    `UPDATE competitions c SET status = 'CLOSED'
      WHERE c.status = 'OPEN' AND c.ends_at <= now()
        AND NOT EXISTS (SELECT 1 FROM competition_entries e WHERE e.competition_id = c.id)`);
  const stuck = await many(
    `SELECT id, name FROM competitions WHERE status = 'OPEN' AND ends_at <= now() LIMIT 5`);
  for (const s of stuck) {
    if (warned.has(s.id)) continue;                     // once per competition, not every minute
    warned.add(s.id);
    console.warn('[compsched] %s (%s) ended without ever starting but has entrants - left for review', s.name, s.id);
  }
  return r.rowCount;
}

async function settleClosed() {
  const due = await many(
    `SELECT c.id,
            (SELECT count(*)::int FROM competition_entries e
              WHERE e.competition_id = c.id) AS entrants
       FROM competitions c
      WHERE c.status = 'CLOSED' AND c.settled_at IS NULL AND c.format <> 'DUEL'
      ORDER BY c.ends_at LIMIT 20`);
  let paid = 0;
  for (const c of due) {
    if (!c.entrants) {
      // Nobody entered: nothing to pay. Mark it so it is not retried forever.
      await query(`UPDATE competitions SET settled_at = now(), settled_pot = 0
                    WHERE id = $1 AND settled_at IS NULL`, [c.id]);
      continue;
    }
    const r = await settleCompetition(c.id);
    if (r.status === 200) paid++;
    else console.warn('[compsched] settle %s: %s', c.id, r.body?.error);
  }
  return paid;
}

// An hourly sprint nobody entered is noise in every list. Remove scheduled
// rows that closed empty more than a day ago; anything with an entry stays.
async function pruneEmpty() {
  const r = await query(
    `DELETE FROM competitions c
      WHERE c.series IS NOT NULL AND c.status = 'CLOSED'
        AND c.ends_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM competition_entries e WHERE e.competition_id = c.id)`);
  return r.rowCount;
}

export async function schedulerTick(now = new Date()) {
  const made = await ensureSlots(now);
  const started = await startDue();
  const settled = await settleClosed();
  const pruned = await pruneEmpty();
  try { await botTick(); } catch (err) { console.warn('[compsched] bot trades failed:', err.message); }
  if (made || started || settled || pruned)
    console.log('[compsched] made %d, started %d, settled %d, pruned %d',
      made, started, settled, pruned);
  return { made, started, settled, pruned };
}

/** Every 60s; skip rather than overlap; unref so it never blocks shutdown. */
export function startCompScheduler({ intervalMs = 60_000 } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await schedulerTick(); }
    catch (err) { console.error('[compsched] tick failed:', err.message); }
    finally { running = false; }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return { stop: () => clearInterval(timer) };
}
