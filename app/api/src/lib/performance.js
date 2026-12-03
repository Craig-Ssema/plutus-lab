// Equity curve and performance summary, rebuilt from a user's orders and daily closes
// rather than stored as a running total.

import { many } from './db.js';
import { fifo, unrealized, maxDrawdown, sharpe, tradeStats, benchmark,
         returnsFrom } from './metrics.js';

export const STARTING_BALANCE = 100000;

export async function performanceFor(userId, { benchmarkSymbol = 'BTC' } = {}) {
  const orders = await many(
    `SELECT a.symbol, o.type AS side, o.amount AS quantity, o.price, o.fee,
            o.created_at AS at
       FROM orders o JOIN assets a ON a.id = o.asset_id
      WHERE o.user_id = $1
      ORDER BY o.created_at ASC`,
    [userId]
  );

  if (!orders.length) {
    return { hasData: false, startingBalance: STARTING_BALANCE };
  }

  // Daily closes for every symbol the user touched, plus the benchmark.
  const symbols = [...new Set(orders.map((o) => o.symbol).concat(benchmarkSymbol))];
  const firstDay = new Date(orders[0].at).toISOString().slice(0, 10);
  const candleRows = await many(
    `SELECT a.symbol, date_trunc('day', c.bucket) AS day, c.close
       FROM asset_candles c JOIN assets a ON a.id = c.asset_id
      WHERE a.symbol = ANY($1) AND c.resolution = 'day'
        AND c.bucket >= $2::date - 7
      ORDER BY 2 ASC`,
    [symbols, firstDay]
  );
  const sampleRows = await many(
    `SELECT a.symbol, date_trunc('day', h.created_at) AS day,
            (array_agg(h.price ORDER BY h.created_at DESC))[1] AS close
       FROM asset_price_history h JOIN assets a ON a.id = h.asset_id
      WHERE a.symbol = ANY($1) AND h.created_at >= $2::date - 7
      GROUP BY a.symbol, 2
      ORDER BY 2 ASC`,
    [symbols, firstDay]
  );

  const known = new Map();            // symbol -> Map(dayISO -> close), real observations only
  const put = (r, overwrite) => {
    const day = new Date(r.day).toISOString().slice(0, 10);
    if (!known.has(r.symbol)) known.set(r.symbol, new Map());
    const m = known.get(r.symbol);
    if (overwrite || !m.has(day)) m.set(day, Number(r.close));
  };
  for (const r of candleRows) put(r, true);
  for (const r of sampleRows) put(r, false);

  // Every calendar day from the first order through today (UTC).
  const allDays = [];
  for (let d = new Date(firstDay + 'T00:00:00Z'), end = new Date(); d <= end;
       d = new Date(d.getTime() + 86_400_000)) {
    allDays.push(d.toISOString().slice(0, 10));
  }

  // Carry forward: seed each symbol with its last close before the window,
  // then fill each day with that day's close or the most recent earlier one.
  const priceBy = new Map();          // symbol -> Map(dayISO -> close)
  for (const sym of symbols) {
    const obs = known.get(sym) ?? new Map();
    const before = [...obs.keys()].filter((k) => k < firstDay).sort();
    let last = before.length ? obs.get(before.at(-1)) : undefined;
    const filled = new Map();
    for (const day of allDays) {
      if (obs.has(day)) last = obs.get(day);
      if (last !== undefined) filled.set(day, last);
    }
    priceBy.set(sym, filled);
  }

  // Per-symbol FIFO, for realized vs unrealized split.
  const bySymbol = new Map();
  for (const o of orders) {
    if (!bySymbol.has(o.symbol)) bySymbol.set(o.symbol, []);
    bySymbol.get(o.symbol).push(o);
  }

  let realizedTotal = 0;
  let allMatches = [];
  const positions = [];
  for (const [symbol, rows] of bySymbol) {
    const r = fifo(rows);
    realizedTotal += r.realized;
    allMatches = allMatches.concat(r.matches);
    const lastClose = priceBy.get(symbol)?.get(allDays.at(-1));
    const u = unrealized(r.openLots, lastClose ?? 0);
    if (u.quantity > 1e-9) {
      positions.push({ symbol, ...u, realized: r.realized });
    }
  }

  // Walk the days, replaying orders to get cash and holdings, then value the
  // book at that day's close.
  let cash = STARTING_BALANCE;
  const held = new Map();             // symbol -> quantity
  let oi = 0;
  const curve = [];

  for (const day of allDays) {
    const dayEnd = new Date(day + 'T23:59:59.999Z');
    while (oi < orders.length && new Date(orders[oi].at) <= dayEnd) {
      const o = orders[oi++];
      const qty = Number(o.quantity), px = Number(o.price), fee = Number(o.fee || 0);
      if (o.side === 'buy') {
        cash -= qty * px + fee;
        held.set(o.symbol, (held.get(o.symbol) || 0) + qty);
      } else {
        cash += qty * px - fee;
        held.set(o.symbol, (held.get(o.symbol) || 0) - qty);
      }
    }
    let holdings = 0;
    for (const [sym, qty] of held) {
      const close = priceBy.get(sym)?.get(day);
      if (close !== undefined) holdings += qty * close;
    }
    curve.push({ day, value: cash + holdings, cash, holdings });
  }

  const dd = maxDrawdown(curve);
  const rets = returnsFrom(curve);
  // Daily periods, so 365 rather than 252 - crypto does not close at the weekend, and using the
  // equities convention here would overstate the annualisation by about 20%.
  const sr = sharpe(rets, { periodsPerYear: 365 });
  const stats = tradeStats(allMatches);

  const benchSeries = [...(priceBy.get(benchmarkSymbol)?.entries() ?? [])]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([, price]) => ({ price }));
  const bench = benchmark(STARTING_BALANCE, benchSeries);

  const endValue = curve.at(-1)?.value ?? STARTING_BALANCE;
  const returnPct = ((endValue - STARTING_BALANCE) / STARTING_BALANCE) * 100;

  return {
    hasData: true,
    startingBalance: STARTING_BALANCE,
    endValue,
    returnPct,
    realized: realizedTotal,
    unrealized: positions.reduce((a, p) => a + p.unrealized, 0),
    cash,
    positions,
    maxDrawdownPct: dd.maxDrawdownPct,
    sharpe: sr.sharpe,
    sharpeNote: sr.note ?? null,
    // Carried so the UI can caption the number honestly.
    sharpePeriods: sr.periods,
    ...stats,
    benchmark: bench ? { symbol: benchmarkSymbol, ...bench } : null,
    // The deflating comparison, and the most useful number here: beating a
    // coin flip is easy, beating buy-and-hold is the actual bar.
    vsBenchmarkPct: bench ? returnPct - bench.returnPct : null,
    curve,
  };
}
