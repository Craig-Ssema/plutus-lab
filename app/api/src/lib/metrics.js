// Trading performance metrics (drawdown, profit factor, FIFO cost basis).
// Pure functions with no database access, so they are easy to unit test.

/**
 * FIFO lot matching.
 *
 * Buys form a queue; each sell consumes from the oldest lot first. This is
 * what tax tools do, and it is the only way "realized" means anything - an
 * average-cost shortcut cannot tell you WHICH shares were sold, so it cannot
 * tell you what was actually realized.
 *
 * trades: [{ side:'buy'|'sell', quantity, price, at }] oldest first.
 * Returns realized P&L, the open lots left over, and the matched pairs so a
 * UI can show its working rather than just a number.
 */
export function fifo(trades) {
  const lots = [];          // open buy lots, oldest first
  const matches = [];
  let realized = 0;
  let proceeds = 0;
  let costOfSold = 0;

  for (const t of trades) {
    const qty = Number(t.quantity);
    const px = Number(t.price);
    if (!(qty > 0)) continue;

    if (t.side === 'buy') {
      lots.push({ qty, price: px, at: t.at });
      continue;
    }

    let remaining = qty;
    while (remaining > 1e-12 && lots.length) {
      const lot = lots[0];
      const take = Math.min(remaining, lot.qty);
      const pnl = (px - lot.price) * take;
      realized += pnl;
      proceeds += px * take;
      costOfSold += lot.price * take;
      matches.push({ quantity: take, buyPrice: lot.price, sellPrice: px,
                     boughtAt: lot.at, soldAt: t.at, pnl });
      lot.qty -= take;
      remaining -= take;
      if (lot.qty <= 1e-12) lots.shift();
    }
    // Selling more than was ever bought is a short.
    if (remaining > 1e-12) {
      matches.push({ quantity: remaining, buyPrice: null, sellPrice: px,
                     soldAt: t.at, pnl: 0, unmatched: true });
    }
  }

  return { realized, proceeds, costOfSold, openLots: lots, matches };
}

/** Unrealized P&L on whatever lots are still open, at a current price. */
export function unrealized(openLots, lastPrice) {
  const px = Number(lastPrice);
  let qty = 0, cost = 0;
  for (const l of openLots) { qty += l.qty; cost += l.qty * l.price; }
  return { quantity: qty, costBasis: cost, marketValue: qty * px,
           unrealized: qty * px - cost,
           avgCost: qty > 0 ? cost / qty : 0 };
}

/**
 * Maximum drawdown: the worst peak-to-trough fall in an equity curve, as a
 * percentage of the peak.
 *
 * The number that stops a leaderboard rewarding recklessness. Two traders
 * can finish the period up 12%; the one who was down 60% on the way there
 * did something different, and only this shows it.
 */
export function maxDrawdown(equityCurve) {
  let peak = -Infinity, worst = 0, peakAt = null, troughAt = null;
  for (const p of equityCurve) {
    const v = Number(p.value);
    if (v > peak) { peak = v; }
    if (peak > 0) {
      const dd = (peak - v) / peak;
      if (dd > worst) { worst = dd; peakAt = peak; troughAt = v; }
    }
  }
  return { maxDrawdownPct: worst * 100, peak: peakAt, trough: troughAt };
}

/**
 * Sharpe ratio from a series of PERIOD RETURNS.
 *
 * Two honesty notes that belong in the report rather than being buried:
 *
 *  - Sharpe over a 90-day paper-trading window is noisy. It is reported
 *    because reviewers expect it, not because it is reliable at this
 *    sample size. `periods` is returned so a caller can say so.
 *  - The risk-free rate is a parameter, not a hardcoded zero. Assuming
 *    zero silently inflates the ratio, which is the most common way this
 *    number is quoted wrongly.
 */
export function sharpe(returns, { riskFreeAnnual = 0, periodsPerYear = 252 } = {}) {
  const n = returns.length;
  if (n < 2) return { sharpe: null, periods: n, note: 'too few periods' };

  const rf = riskFreeAnnual / periodsPerYear;
  const excess = returns.map((r) => Number(r) - rf);
  const mean = excess.reduce((a, b) => a + b, 0) / n;
  // Sample standard deviation (n-1): these are a sample of possible
  // outcomes, not the whole population.
  const variance = excess.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (sd === 0) return { sharpe: null, periods: n, note: 'zero variance' };

  return { sharpe: (mean / sd) * Math.sqrt(periodsPerYear), periods: n,
           annualised: true };
}

/**
 * Win rate, profit factor, average win vs average loss.
 *
 * Profit factor is gross profit / gross loss. Above 1 means the wins pay for
 * the losses; it is the metric that survives a high win rate with one
 * disastrous trade, which is why the Transaction History page is right to
 * show it.
 */
export function tradeStats(matches) {
  const closed = matches.filter((m) => !m.unmatched);
  const wins = closed.filter((m) => m.pnl > 0);
  const losses = closed.filter((m) => m.pnl < 0);
  const grossProfit = wins.reduce((a, m) => a + m.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, m) => a + m.pnl, 0));
  return {
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: closed.length ? (wins.length / closed.length) * 100 : 0,
    avgWin: wins.length ? grossProfit / wins.length : 0,
    avgLoss: losses.length ? grossLoss / losses.length : 0,
    grossProfit,
    grossLoss,
    // Infinity when there are no losses at all.
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
  };
}

/**
 * Benchmark: what the same money would have done just holding one asset.
 *
 * Roadmap item 1 asks for this against BTC. It is the most deflating and
 * most useful number on the page - beating a coin flip is easy, beating
 * buy-and-hold is the actual bar.
 */
export function benchmark(startValue, series) {
  if (!series || series.length < 2) return null;
  const first = Number(series[0].price);
  const last = Number(series[series.length - 1].price);
  if (!(first > 0)) return null;
  const units = Number(startValue) / first;
  return {
    startValue: Number(startValue),
    endValue: units * last,
    returnPct: ((last - first) / first) * 100,
  };
}

/** Period-over-period simple returns from an equity curve. */
export function returnsFrom(equityCurve) {
  const out = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = Number(equityCurve[i - 1].value);
    const cur = Number(equityCurve[i].value);
    if (prev > 0) out.push((cur - prev) / prev);
  }
  return out;
}
