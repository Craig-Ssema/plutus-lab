// Competition clock and the prices at that clock. Replay competitions run through a past
// market faster than real time, and only ever see candles that had closed by the clock time.

import { many, one } from './db.js';

const WIDTH = { '5min': '5 minutes', hour: '1 hour', day: '1 day' };

export function clockFor(comp, now = new Date()) {
  if (comp.format !== 'REPLAY') return now;
  const s = new Date(comp.starts_at).getTime(), e = new Date(comp.ends_at).getTime();
  const f = Math.min(1, Math.max(0, (now.getTime() - s) / (e - s)));
  const a = new Date(comp.replay_from).getTime(), b = new Date(comp.replay_to).getTime();
  return new Date(a + f * (b - a));
}

/** Historical speed-up, e.g. 3.5 = one real hour covers 3.5 market hours. */
export function replaySpeed(comp) {
  if (comp.format !== 'REPLAY') return 1;
  return (new Date(comp.replay_to) - new Date(comp.replay_from)) /
         (new Date(comp.ends_at) - new Date(comp.starts_at));
}

/** Last CLOSED candle close at or before `at`, finest resolution available. */
async function replayPrices(at, symbols = null) {
  for (const res of ['5min', 'hour', 'day']) {
    const rows = await many(
      `SELECT DISTINCT ON (a.symbol) a.symbol, c.close, c.bucket
         FROM asset_candles c JOIN assets a ON a.id = c.asset_id
        WHERE c.resolution = $1
          AND c.bucket + $2::interval <= $3
          AND c.bucket > $3::timestamptz - interval '3 days'
          AND ($4::text[] IS NULL OR a.symbol = ANY($4))
        ORDER BY a.symbol, c.bucket DESC`,
      [res, WIDTH[res], at, symbols]);
    if (rows.length) {
      return new Map(rows.map((r) => [r.symbol,
        { price: Number(r.close), asof: at, source: `replay:${res}` }]));
    }
  }
  return new Map();
}

async function livePrices(symbols = null) {
  const rows = await many(
    `SELECT a.symbol, a.price, h.created_at AS asof
       FROM assets a
       LEFT JOIN LATERAL (SELECT created_at FROM asset_price_history
                           WHERE asset_id = a.id ORDER BY created_at DESC LIMIT 1) h ON true
      WHERE ($1::text[] IS NULL OR a.symbol = ANY($1))`, [symbols]);
  return new Map(rows.map((r) => [r.symbol,
    { price: Number(r.price), asof: r.asof, source: 'lab-feed' }]));
}

/** symbol -> { price, asof, source } for this competition, right now. */
export async function pricesFor(comp, symbols = null) {
  return comp.format === 'REPLAY'
    ? replayPrices(clockFor(comp), symbols)
    : livePrices(symbols);
}

export async function loadComp(id) {
  return one(
    `SELECT id, name, status, format, visibility, created_by, invited_user_id,
            starts_at, ends_at, starting_balance, allowed_symbols,
            replay_from, replay_to, replay_label
       FROM competitions WHERE id = $1`, [id]);
}
