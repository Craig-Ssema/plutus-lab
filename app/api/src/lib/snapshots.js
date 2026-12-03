// Leaderboard snapshot job. Every minute it values each competition entry and stores one row,
// so the board is cheap to read and the same for everyone.

import { many, one, tx } from './db.js';
import { publish } from './realtime.js';
import { maxDrawdown } from './metrics.js';
import { loadComp, pricesFor } from './compclock.js';

export async function takeSnapshot(competitionId, { final = false } = {}) {
  const comp = await loadComp(competitionId);
  if (!comp) return { ok: false, reason: 'no_competition' };

  // Prices at the COMPETITION clock: live for most formats, the replayed historical moment for a
  // Crash Cup.
  const prices = new Map(
    [...(await pricesFor(comp)).entries()].map(([s, q]) => [s, q.price]));

  const entries = await many(
    `SELECT e.id, e.user_id, e.joined_at, e.disqualified, w.cash
       FROM competition_entries e
       JOIN competition_wallets w ON w.entry_id = e.id
      WHERE e.competition_id = $1`, [competitionId]);

  const holdings = await many(
    `SELECT h.entry_id, h.symbol, h.quantity
       FROM competition_holdings h
       JOIN competition_entries e ON e.id = h.entry_id
      WHERE e.competition_id = $1`, [competitionId]);

  const tradeCounts = new Map(
    (await many(
      `SELECT o.entry_id, count(*)::int AS n
         FROM competition_orders o
         JOIN competition_entries e ON e.id = o.entry_id
        WHERE e.competition_id = $1 AND o.status = 'FILLED'
        GROUP BY o.entry_id`, [competitionId]))
      .map((r) => [r.entry_id, r.n]));

  const heldBy = new Map();
  for (const h of holdings) {
    if (!heldBy.has(h.entry_id)) heldBy.set(h.entry_id, []);
    heldBy.get(h.entry_id).push(h);
  }

  const start = Number(comp.starting_balance);
  const rows = entries
    // A disqualified entry leaves the board rather than sitting at the
    // bottom: a rank implies a valid result, and a disqualified one is not.
    .filter((e) => !e.disqualified)
    .map((e) => {
      let value = Number(e.cash);
      for (const h of heldBy.get(e.id) ?? []) {
        const px = prices.get(h.symbol);
        if (px !== undefined) value += Number(h.quantity) * px;
      }
      return { entryId: e.id, value, joinedAt: e.joined_at,
               trades: tradeCounts.get(e.id) ?? 0,
               returnPct: ((value - start) / start) * 100 };
    });

  rows.sort((a, b) =>
    b.value - a.value ||
    a.trades - b.trades ||
    new Date(a.joinedAt) - new Date(b.joinedAt));

  // Drawdown from this entry's own snapshot history, so the column beside rank means something from
  // the first snapshot rather than appearing later.
  const history = await many(
    `SELECT entry_id, taken_at, portfolio_value
       FROM leaderboard_snapshots WHERE competition_id = $1
      ORDER BY taken_at ASC`, [competitionId]);
  const curveBy = new Map();
  for (const h of history) {
    if (!curveBy.has(h.entry_id)) curveBy.set(h.entry_id, []);
    curveBy.get(h.entry_id).push({ value: Number(h.portfolio_value) });
  }

  const takenAt = new Date();
  await tx(async (client) => {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const curve = (curveBy.get(r.entryId) ?? []).concat([{ value: r.value }]);
      const dd = maxDrawdown(curve).maxDrawdownPct;
      await client.query(
        `INSERT INTO leaderboard_snapshots
           (competition_id, taken_at, entry_id, rank, portfolio_value,
            return_pct, max_drawdown, trade_count)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (competition_id, taken_at, entry_id) DO NOTHING`,
        [competitionId, takenAt, r.entryId, i + 1, r.value,
         r.returnPct, dd, r.trades]);
    }

    if (final) {
      // Freeze: copy rank and value onto the entry, then CLOSE. After this
      // no order is accepted and the ranks never move.
      for (let i = 0; i < rows.length; i++) {
        await client.query(
          `UPDATE competition_entries
              SET final_rank = $2, final_value = $3 WHERE id = $1`,
          [rows[i].entryId, i + 1, rows[i].value]);
      }
      await client.query(
        `UPDATE competitions SET status = 'CLOSED' WHERE id = $1`,
        [competitionId]);
    }
  });

  publish(`competition:${competitionId}`, 'leaderboard', {
    takenAt, top: rows.slice(0, 10) });

  return { ok: true, takenAt, entries: rows.length, final };
}

/**
 * Run every 60s. Snapshots every RUNNING competition, and takes the final
 * snapshot for any whose ends_at has passed.
 *
 * unref() so the timer never keeps the process alive during shutdown - a
 * job that blocks SIGTERM turns a deploy into a hang.
 */
export function startSnapshotJob({ intervalMs = 60_000 } = {}) {
  let running = false;
  const tick = async () => {
    // Skip rather than queue: if a tick is slow, piling the next one on top makes it slower, and a
    // missed snapshot is a gap while an overlapping one is corrupt data.
    if (running) return;
    running = true;
    try {
      const live = await many(
        `SELECT id, ends_at FROM competitions WHERE status = 'RUNNING'`);
      for (const c of live) {
        await takeSnapshot(c.id, { final: new Date(c.ends_at) <= new Date() });
      }
    } catch (err) {
      console.error('[snapshots] tick failed:', err.message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return { stop: () => clearInterval(timer) };
}
