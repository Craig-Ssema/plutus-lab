// Candlestick data for the charts. Uses stored exchange candles, plus the latest price samples
// for the candle that is still forming. Nothing is interpolated.

import { many, one } from '../lib/db.js';

// base = the stored resolution to read; group = what the chart receives. read = how far back to
// read, so MA 50 / MACD have history before the first candle shown (the "warm-up"); back = what
// the chart shows.
const WINDOWS = {
  '1D': { back: '1 day',    read: '1 day 6 hours', stockRead: '12 days',  sessions: 1, base: '5min', group: '5min' },
  '5D': { back: '5 days',   read: '8 days',        stockRead: '30 days',  sessions: 5, base: 'hour', group: 'hour' },
  '1M': { back: '1 month',  read: '4 months',      stockRead: '5 months',             base: 'day',  group: 'day'  },
  '3M': { back: '3 months', read: '6 months',      stockRead: '7 months',             base: 'day',  group: 'day'  },
  '1Y': { back: '1 year',   read: '15 months',     stockRead: '16 months',            base: 'day',  group: 'day'  },
  '5Y': { back: '5 years',  read: '6 years',       stockRead: '6 years',              base: 'day',  group: 'week' },
};
const BACK_MS = { '1D': 864e5, '5D': 5 * 864e5, '1M': 31 * 864e5, '3M': 92 * 864e5, '1Y': 366 * 864e5, '5Y': 5 * 366 * 864e5 };
const WARMUP = 60;   // candles of history sent before the window, for the indicators

const n = (v) => (v === null || v === undefined ? null : Number(v));
const out = (r) => ({
  time: new Date(r.t).toISOString(),
  timestamp: r.t,           // ms since epoch, for charts that need a number
  open: r.open, high: r.high, low: r.low, close: r.close,
  volume: r.volume,         // exchange volume; null where never recorded
});

// ---- US stock market hours (New York time, so daylight saving is handled)
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function ny(ms) {
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, weekend: p.weekday === 'Sat' || p.weekday === 'Sun', min: Number(p.hour) * 60 + Number(p.minute) };
}
const WIDTH_MS = { '5min': 3e5, hour: 36e5, day: 864e5 };
// Does a bucket starting at ms overlap the 09:30-16:00 session on a weekday?
function inSession(ms, base) {
  const s = ny(ms);
  if (s.weekend) return false;
  if (base === 'day') return true;
  const end = s.min + WIDTH_MS[base] / 6e4;
  return s.min < 16 * 60 && end > 9 * 60 + 30;
}
// The exchange's closing-auction print: a zero-range, zero-volume bar at 16:00.
const isClosingPrint = (r) => r.high === r.low && !r.volume;

// Monday 00:00 UTC of the week containing ms.
function weekStart(ms) {
  const d = new Date(ms);
  const dow = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow);
}

function groupWeekly(rows) {
  const out = [];
  for (const r of rows) {
    const t = weekStart(r.t);
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.high = Math.max(last.high, r.high);
      last.low = Math.min(last.low, r.low);
      last.close = r.close;
      if (r.volume !== null) last.volume = (last.volume ?? 0) + r.volume;
    } else {
      out.push({ ...r, t });
    }
  }
  return out;
}

// Build one chart response. Returns null for an unknown symbol.
async function buildChart(symbol, tf) {
    const W = WINDOWS[tf];
    const { base, group } = W;

    const asset = await one(
      `SELECT id, symbol, name, price, type, updated_at FROM assets WHERE symbol = $1`, [symbol]);
    if (!asset) return null;
    const stock = String(asset.type).toLowerCase() === 'stock';
    const back = stock ? W.stockRead : W.read;

    // 1. exchange candles
    const candles = (await many(
      `SELECT bucket AS t, open, high, low, close, volume, fetched_at
         FROM asset_candles
        WHERE asset_id = $1 AND resolution = $2
          AND bucket > now() - $3::interval
        ORDER BY bucket`,
      [asset.id, base, back])).map((r) => ({
        t: new Date(r.t).getTime(),
        open: n(r.open), high: n(r.high), low: n(r.low), close: n(r.close),
        volume: n(r.volume), asOf: new Date(r.fetched_at).getTime(), src: 'exchange',
      }));

    // 2. feeder samples, bucketed in UTC to line up with exchange candles.
    const since = candles.length ? new Date(candles[candles.length - 1].t) : null;
    // date_bin handles any width (5 minutes); origin = epoch, so buckets
    // start on :00, :05, ... UTC exactly like the exchange's candles.
    const width = { '5min': '5 minutes', hour: '1 hour', day: '1 day' }[base];
    const samples = (await many(
      `SELECT DISTINCT
              date_bin($3::interval, created_at, 'epoch'::timestamptz) AS t,
              first_value(price) OVER w AS open,
              max(price)         OVER w AS high,
              min(price)         OVER w AS low,
              last_value(price)  OVER w AS close,
              max(created_at)    OVER w AS last_at
         FROM asset_price_history
        WHERE asset_id = $1
          AND created_at > now() - $2::interval
          AND ($4::timestamptz IS NULL OR created_at >= $4::timestamptz)
       WINDOW w AS (
              PARTITION BY date_bin($3::interval, created_at, 'epoch'::timestamptz)
              ORDER BY created_at
              ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
        ORDER BY t`,
      [asset.id, back, width, since])).map((r) => ({
        t: new Date(r.t).getTime(),
        open: n(r.open), high: n(r.high), low: n(r.low), close: n(r.close),
        volume: null, asOf: new Date(r.last_at).getTime(), src: 'feed',
      }));

    // 3. merge: exchange candles are authoritative for finished buckets; a feeder bucket extends the
    // series past the last candle, and in the shared bucket the newer observation decides the close.
    const byT = new Map(candles.map((c) => [c.t, c]));
    for (const s of samples) {
      const c = byT.get(s.t);
      if (!c) { byT.set(s.t, s); continue; }
      c.high = Math.max(c.high, s.high);
      c.low = Math.min(c.low, s.low);
      if (s.asOf > c.asOf) { c.close = s.close; c.asOf = s.asOf; }
    }
    let rows = [...byT.values()].sort((a, b) => a.t - b.t);
    // Stocks: the market is shut nights and weekends. Drop the feeder's flat
    // samples taken while it is closed and the exchange's 16:00 closing print.
    if (stock) rows = rows.filter((r) => (r.src === 'exchange' || inSession(r.t, base)) && !(base !== 'day' && isClosingPrint(r)));
    if (group === 'week') rows = groupWeekly(rows);

    // Where the visible window starts; up to WARMUP rows before it are sent
    // too, so the moving averages and MACD are right from the first candle.
    let start;
    if (stock && W.sessions) {
      const days = [...new Set(rows.map((r) => ny(r.t).day))].slice(-W.sessions);
      start = rows.findIndex((r) => ny(r.t).day === days[0]);
    } else {
      const from = Date.now() - BACK_MS[tf];
      start = rows.findIndex((r) => r.t > from);
    }
    if (start < 0) start = rows.length;
    const cut = Math.max(0, start - WARMUP);
    rows = rows.slice(cut);
    const warmup = start - cut;

    const used = new Set(rows.slice(warmup).map((r) => r.src));
    return {
      symbol: asset.symbol,
      name: asset.name,
      type: asset.type,
      timeframe: tf,
      resolution: group,
      source: [...used].join('+') || 'none',
      points: rows.length - warmup,
      market: stock ? 'stock' : 'always_open',
      last_price: Number(asset.price),
      ohlcv: rows.slice(warmup).map(out),
      // History before the window, only for indicators (MA 50, MACD). Kept
      // separate so other charts reading `ohlcv` are unchanged.
      warmup: rows.slice(0, warmup).map(out),
    };
}

// Short cache, and never make a viewer wait for a rebuild they don't need. The queries take ~2 ms,
// but on the lab's 2-core VM (mostly busy running the emulated network) a chart request can stall.
const CACHE_FRESH_MS = 15_000;
const CACHE_STALE_MS = 5 * 60_000;
const cache = new Map();      // "BTC|1D" -> { at, body }
const building = new Map();   // "BTC|1D" -> Promise<body|null>

function rebuild(key, symbol, tf) {
  if (!building.has(key)) {
    building.set(key, buildChart(symbol, tf)
      .then((body) => { if (body) cache.set(key, { at: Date.now(), body }); return body; })
      .finally(() => building.delete(key)));
  }
  return building.get(key);
}

export function mountCharts(app, { wrap }) {
  app.get('/api/charts/:symbol', wrap(async (req, res) => {
    const symbol = String(req.params.symbol || '').toUpperCase();
    const tf = WINDOWS[req.query.timeframe] ? req.query.timeframe : '1M';
    const key = symbol + '|' + tf;
    const hit = cache.get(key);
    const age = hit ? Date.now() - hit.at : Infinity;

    if (age < CACHE_FRESH_MS) {
      res.set('X-Chart-Cache', 'fresh');
      return res.json(hit.body);
    }
    const pending = rebuild(key, symbol, tf);
    if (age < CACHE_STALE_MS) {
      pending.catch((err) => console.error('[charts] background rebuild failed:', err.message));
      res.set('X-Chart-Cache', 'stale');
      return res.json(hit.body);
    }
    const body = await pending;
    if (!body) return res.status(404).json({ error: 'unknown_symbol' });
    res.set('X-Chart-Cache', 'miss');
    return res.json(body);
  }));
}
