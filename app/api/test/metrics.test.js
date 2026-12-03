// Unit tests for lib/metrics.js. Expected values are worked out by hand.
// Run: node --test test/metrics.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fifo, unrealized, maxDrawdown, sharpe, tradeStats, benchmark,
         returnsFrom } from '../src/lib/metrics.js';

const near = (a, b, tol = 1e-9) =>
  assert.ok(Math.abs(a - b) < tol, `expected ${b}, got ${a}`);

test('fifo: oldest lot is consumed first', () => {
  // Buy 1 @ 100, buy 1 @ 200, sell 1 @ 250.
  const r = fifo([
    { side: 'buy',  quantity: 1, price: 100 },
    { side: 'buy',  quantity: 1, price: 200 },
    { side: 'sell', quantity: 1, price: 250 },
  ]);
  near(r.realized, 150);
  assert.equal(r.openLots.length, 1);
  near(r.openLots[0].price, 200);
});

test('fifo: one sell spanning several lots', () => {
  // Buy 2 @ 10, buy 3 @ 20, sell 4 @ 30.
  const r = fifo([
    { side: 'buy',  quantity: 2, price: 10 },
    { side: 'buy',  quantity: 3, price: 20 },
    { side: 'sell', quantity: 4, price: 30 },
  ]);
  near(r.realized, 60);
  assert.equal(r.matches.length, 2);
  near(r.openLots[0].qty, 1);
});

test('fifo: a loss is realized as a negative', () => {
  // Buy 1 @ 100, sell 1 @ 60 -> -40.
  const r = fifo([
    { side: 'buy',  quantity: 1, price: 100 },
    { side: 'sell', quantity: 1, price: 60 },
  ]);
  near(r.realized, -40);
});

test('fifo: selling more than was bought is flagged, not booked as profit', () => {
  // Buy 1 @ 100, sell 3 @ 150. Only 1 can be matched: (150-100)*1 = 50.
  // The other 2 must NOT be booked as 150*2 = 300 of profit.
  const r = fifo([
    { side: 'buy',  quantity: 1, price: 100 },
    { side: 'sell', quantity: 3, price: 150 },
  ]);
  near(r.realized, 50);
  const unmatched = r.matches.filter((m) => m.unmatched);
  assert.equal(unmatched.length, 1);
  near(unmatched[0].quantity, 2);
});

test('unrealized: open lots valued at the current price', () => {
  // Two lots: 1 @ 100 and 1 @ 200. Cost 300, qty 2, avg 150.
  // At 250 the market value is 500, so unrealized is +200.
  const u = unrealized([{ qty: 1, price: 100 }, { qty: 1, price: 200 }], 250);
  near(u.quantity, 2);
  near(u.costBasis, 300);
  near(u.marketValue, 500);
  near(u.unrealized, 200);
  near(u.avgCost, 150);
});

test('maxDrawdown: worst peak-to-trough, not first-to-last', () => {
  // 100 -> 150 -> 75 -> 200.
  const d = maxDrawdown([{ value: 100 }, { value: 150 },
                         { value: 75 },  { value: 200 }]);
  near(d.maxDrawdownPct, 50);
});

test('maxDrawdown: a curve that only rises has none', () => {
  const d = maxDrawdown([{ value: 100 }, { value: 110 }, { value: 120 }]);
  near(d.maxDrawdownPct, 0);
});

test('maxDrawdown: catches the high-win-rate blowup', () => {
  // Nine small gains then one collapse - the case a win rate hides.
  const curve = [{ value: 100 }];
  for (let i = 0; i < 9; i++) curve.push({ value: curve.at(-1).value * 1.02 });
  curve.push({ value: 40 });
  const d = maxDrawdown(curve);
  // Peak is 100 * 1.02^9 = 119.509...  (119.509 - 40)/119.509 = 66.53%
  assert.ok(d.maxDrawdownPct > 66 && d.maxDrawdownPct < 67,
            `got ${d.maxDrawdownPct}`);
});

test('tradeStats: profit factor survives a high win rate', () => {
  // Nine wins of +1 (gross profit 9), one loss of -50 (gross loss 50).
  // Win rate 90%, profit factor 9/50 = 0.18 - i.e. losing money.
  const matches = [];
  for (let i = 0; i < 9; i++) matches.push({ pnl: 1 });
  matches.push({ pnl: -50 });
  const s = tradeStats(matches);
  near(s.winRatePct, 90);
  near(s.profitFactor, 0.18);
  assert.ok(s.profitFactor < 1, 'profit factor must expose the loss');
});

test('tradeStats: no losses yet reports null, not Infinity', () => {
  const s = tradeStats([{ pnl: 5 }, { pnl: 3 }]);
  assert.equal(s.profitFactor, null);
});

test('sharpe: zero variance is null rather than Infinity', () => {
  const s = sharpe([0.01, 0.01, 0.01, 0.01]);
  assert.equal(s.sharpe, null);
  assert.equal(s.note, 'zero variance');
});

test('sharpe: a risk-free rate lowers the ratio', () => {
  const r = [0.01, -0.005, 0.02, 0.0, 0.015, -0.01];
  const withoutRf = sharpe(r).sharpe;
  const withRf = sharpe(r, { riskFreeAnnual: 0.04 }).sharpe;
  assert.ok(withRf < withoutRf,
            'assuming rf = 0 silently inflates Sharpe');
});

test('sharpe: too few periods is honest about it', () => {
  assert.equal(sharpe([0.01]).sharpe, null);
});

test('benchmark: buy and hold over the same window', () => {
  // $1000 into an asset that goes 100 -> 125 is 10 units -> $1250, +25%.
  const b = benchmark(1000, [{ price: 100 }, { price: 110 }, { price: 125 }]);
  near(b.endValue, 1250);
  near(b.returnPct, 25);
});

test('returnsFrom: period-over-period, not cumulative', () => {
  const r = returnsFrom([{ value: 100 }, { value: 110 }, { value: 99 }]);
  near(r[0], 0.1);
  near(r[1], -0.1);
});
