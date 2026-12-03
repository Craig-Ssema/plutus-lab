// Tests for the payout maths. The main check: the pot always adds up, with no credits
// created or lost by rounding.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  paidPlaces, placeWeights, splitCents, computeAwards, potCents, projectedTable,
} from '../src/lib/prizes.js';

// --- paid places -----------------------------------------------------------

test('paid places scale with the field', () => {
  assert.equal(paidPlaces(0),   0);
  assert.equal(paidPlaces(1),   1);
  assert.equal(paidPlaces(2),   1);
  assert.equal(paidPlaces(3),   2);
  assert.equal(paidPlaces(5),   2);
  assert.equal(paidPlaces(6),   3);
  assert.equal(paidPlaces(9),   3);
  assert.equal(paidPlaces(10),  2 <= 2 ? 2 : 2);   // 10 * 0.2 = 2
  assert.equal(paidPlaces(50),  10);
  assert.equal(paidPlaces(500), 10);               // capped
});

// --- weights ---------------------------------------------------------------

test('weights sum to 1 and decrease', () => {
  for (const n of [1, 2, 3, 5, 10]) {
    const w = placeWeights(n);
    assert.equal(w.length, n);
    assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-12,
      `weights for ${n} must sum to 1`);
    for (let i = 1; i < n; i++) assert.ok(w[i] < w[i - 1], 'must decay');
  }
});

test('three places land near the familiar 50/30/20', () => {
  const [a, b, c] = placeWeights(3);
  assert.ok(a > 0.50 && a < 0.55, `1st was ${a}`);
  assert.ok(b > 0.26 && b < 0.31, `2nd was ${b}`);
  assert.ok(c > 0.17 && c < 0.22, `3rd was ${c}`);
});

// --- the invariant ---------------------------------------------------------

test('splitCents never loses or invents a cent', () => {
  for (const total of [0, 1, 2, 7, 99, 100, 101, 12345, 1000000, 333333]) {
    for (const n of [1, 2, 3, 7, 10]) {
      const parts = splitCents(total, placeWeights(n));
      assert.equal(parts.reduce((a, b) => a + b, 0), total,
        `total ${total} across ${n} places`);
      assert.ok(parts.every((p) => p >= 0), 'no negative share');
    }
  }
});

test('splitCents gives leftover cents to the better places', () => {
  // 10 cents, 3 places: exact shares are 5.24 / 2.81 / 1.95.
  const parts = splitCents(10, placeWeights(3));
  assert.equal(parts.reduce((a, b) => a + b, 0), 10);
  assert.deepEqual(parts, [5, 3, 2]);
});

test('a pot too small to split still pays out entirely', () => {
  const parts = splitCents(1, placeWeights(5));
  assert.equal(parts.reduce((a, b) => a + b, 0), 1);
});

// --- full award computation ------------------------------------------------

const trader = (id, ret, dd, trades = 10, rookie = false) => ({
  entry_id: id, username: id, return_pct: ret, max_drawdown: dd,
  trade_count: trades, is_rookie: rookie,
});

test('the whole pot is allocated when there are winners', () => {
  const standings = [
    trader('a',  22.0,  9.0),
    trader('b',  14.0,  2.5),
    trader('c',   8.0, 11.0),
    trader('d',   3.0,  6.0),
    trader('e',  -2.0,  8.0),
    trader('f',  -9.0, 15.0, 10, true),
  ];
  const r = computeAwards({ potCents: 100000, standings });
  const paid = r.awards.reduce((a, x) => a + x.amountCents, 0);
  assert.equal(paid + r.unallocatedCents, 100000, 'nothing vanishes');
  assert.equal(r.unallocatedCents, 0, 'everything is awarded');
});

test('risk prize rewards the steadier trader, not the biggest number', () => {
  const standings = [
    trader('reckless', 30.0, 30.0),   // score 1.0
    trader('steady',   10.0,  2.0),   // score 5.0
  ];
  const r = computeAwards({ potCents: 100000, standings });

  const rankWinner = r.awards.find((a) => a.category === 'RANK' && a.rank === 1);
  const riskWinner = r.awards.find((a) => a.category === 'RISK' && a.rank === 1);

  assert.equal(rankWinner.entryId, 'reckless', 'raw return still wins the placing');
  assert.equal(riskWinner.entryId, 'steady',   'risk-adjusted goes to the steady one');
});

test('a trader who never traded cannot win', () => {
  // The case the seeded leaderboard actually produced: in a falling market
  // an untouched entry sits at 0.00% and beats everyone who participated.
  const standings = [
    trader('did_nothing',  0.0, 0.0, 0),
    trader('actually_traded', -5.0, 12.0, 40),
  ];
  const r = computeAwards({ potCents: 50000, standings });
  assert.ok(!r.awards.some((a) => a.entryId === 'did_nothing'),
    'an entry with no trades must not be paid');
  assert.equal(r.awards.find((a) => a.category === 'RANK').entryId, 'actually_traded');
});

test('nobody in profit means no risk prize, and the share is NOT lost', () => {
  const standings = [trader('x', -3.0, 9.0), trader('y', -11.0, 20.0)];
  const r = computeAwards({ potCents: 100000, standings });
  assert.ok(!r.awards.some((a) => a.category === 'RISK'),
    'a losing field wins no risk prize');
  // The bug this pins down: the risk share used to be carved out of the pot and then simply never
  // awarded, so 15% of a real competition's prize pool silently went nowhere.
  assert.equal(r.unallocatedCents, 0, 'the unclaimed share folds into the rank pot');
  const paid = r.awards.reduce((a, x) => a + x.amountCents, 0);
  assert.equal(paid, 100000, 'the whole pot is distributed');
});

test('the rookie prize goes to the best newcomer who did NOT already place', () => {
  // With few competitions in the system almost everyone is a "newcomer", so
  // without the placed-already exclusion the rank winner collects twice.
  const standings = [
    trader('new1', 20.0, 5.0, 10, true),   // wins 1st on merit
    trader('new2',  9.0, 4.0, 10, true),
    trader('new3',  4.0, 3.0, 10, true),
    trader('vet',   1.0, 2.0),
  ];
  const r = computeAwards({ potCents: 100000, standings });
  const rookies = r.awards.filter((a) => a.category === 'ROOKIE');
  assert.equal(rookies.length, 1, 'exactly one rookie prize');
  assert.notEqual(rookies[0].entryId, 'new1', 'the rank winner must not win it too');
});

test('every winner appears once per category, and the pot fully distributes', () => {
  const standings = [
    trader('a', 30.0, 25.0),
    trader('b', 12.0,  2.0, 10, true),
    trader('c',  5.0,  4.0),
    trader('d', -1.0,  6.0),
  ];
  const r = computeAwards({ potCents: 250000, standings });
  const seen = new Set();
  for (const a of r.awards) {
    const key = `${a.entryId}:${a.category}`;
    assert.ok(!seen.has(key), `duplicate award ${key}`);
    seen.add(key);
  }
  assert.equal(r.unallocatedCents, 0);
  assert.equal(r.awards.reduce((s, a) => s + a.amountCents, 0), 250000);
});

test('an empty or zero-value competition pays nothing and crashes nothing', () => {
  assert.equal(computeAwards({ potCents: 0, standings: [] }).awards.length, 0);
  assert.equal(computeAwards({ potCents: 100, standings: [] }).unallocatedCents, 100);
  assert.equal(computeAwards({ potCents: 0, standings: [trader('a', 5, 1)] }).awards.length, 0);
});

test('one entrant takes the rank pot without breaking the split', () => {
  const r = computeAwards({ potCents: 10000, standings: [trader('solo', 5.0, 1.0)] });
  const paid = r.awards.reduce((a, x) => a + x.amountCents, 0);
  assert.equal(paid + r.unallocatedCents, 10000);
  assert.ok(r.awards.some((a) => a.category === 'RANK' && a.entryId === 'solo'));
});

test('awards never exceed the pot, over many random fields', () => {
  // A fuzz pass: the arithmetic has enough branches that hand-picked cases
  // are not convincing on their own.
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

  for (let trial = 0; trial < 300; trial++) {
    const n = 1 + Math.floor(rnd() * 40);
    const standings = Array.from({ length: n }, (_, i) =>
      trader(`e${i}`, (rnd() - 0.4) * 60, rnd() * 40,
             Math.floor(rnd() * 20), rnd() < 0.2))
      .sort((a, b) => b.return_pct - a.return_pct);

    const pot = Math.floor(rnd() * 5_000_00);
    const r = computeAwards({ potCents: pot, standings });
    const paid = r.awards.reduce((a, x) => a + x.amountCents, 0);

    assert.ok(paid <= pot, `trial ${trial}: paid ${paid} > pot ${pot}`);
    assert.equal(paid + r.unallocatedCents, pot, `trial ${trial}: pot must balance`);
    assert.ok(r.awards.every((a) => a.amountCents > 0), 'no zero-value awards');

    // Whenever anybody is eligible the pot must distribute COMPLETELY -
    // no share may be carved out for a prize that has no winner.
    const anyEligible = standings.some((s) => s.trade_count >= 1);
    if (anyEligible && pot > 0) {
      assert.equal(r.unallocatedCents, 0,
        `trial ${trial}: ${r.unallocatedCents} cents left undistributed`);
    }
  }
});

// --- pot and projection ----------------------------------------------------

test('pot is the guarantee plus the fees taken', () => {
  assert.equal(potCents({ guaranteedCents: 50000, entryFeeCents: 1000, entrants: 12 }), 62000);
  assert.equal(potCents({}), 0);
});

test('the projected table shown before entry also balances', () => {
  const rows = projectedTable({ potCents: 100000, entrants: 20 });
  const sum  = rows.reduce((a, r) => a + r.amountCents, 0);
  assert.equal(sum, Math.floor(100000 * 0.80), 'projection must equal the rank share');
});
