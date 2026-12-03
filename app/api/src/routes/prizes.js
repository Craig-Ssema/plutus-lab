// Prize pool endpoints. Settling a competition is admin-only, runs in one transaction
// and is idempotent.

import { one, many, tx } from '../lib/db.js';
import { audit, AUDIT } from '../lib/audit.js';
import * as credits from '../lib/credits.js';
import {
  computeAwards, potCents, projectedTable, toCents, fromCents,
} from '../lib/prizes.js';

async function potFor(comp) {
  const n = await one(
    `SELECT count(*)::int AS n FROM competition_entries
      WHERE competition_id = $1 AND NOT disqualified`, [comp.id]);
  return {
    entrants: n.n,
    cents: potCents({
      guaranteedCents: toCents(comp.guaranteed_pot),
      entryFeeCents:   toCents(comp.entry_fee),
      entrants:        n.n,
    }),
  };
}

/** The final standings, in the shape prizes.js expects. */
function finalStandings(competitionId) {
  return many(
    `WITH latest AS (
       SELECT max(taken_at) AS t FROM leaderboard_snapshots
        WHERE competition_id = $1
     )
     SELECT s.entry_id, p.username, s.rank,
            s.return_pct, s.max_drawdown, s.trade_count,
            -- A rookie is someone for whom THIS is their only entry, decided
            -- from the data rather than from a flag nobody remembers to set.
            (SELECT count(*) FROM competition_entries e2
              WHERE e2.user_id = e.user_id) = 1 AS is_rookie
       FROM leaderboard_snapshots s
       JOIN latest ON s.taken_at = latest.t
       JOIN competition_entries e ON e.id = s.entry_id
       JOIN profiles p ON p.id = e.user_id
      WHERE s.competition_id = $1 AND NOT e.disqualified
        AND e.suspended_at IS NULL
      ORDER BY s.rank`,
    [competitionId]);
}

export function mountPrizes(app, { requireAuth, requireAdmin, wrap }) {

  // ---- what is this pot worth, and how would it split? --------------------
  app.get('/api/competitions/:id/pot', wrap(async (req, res) => {
    const c = await one(
      `SELECT id, entry_fee, guaranteed_pot, rank_share, risk_share,
              rookie_share, settled_at, settled_pot, status
         FROM competitions WHERE id = $1`, [req.params.id]);
    if (!c) return res.status(404).json({ error: 'not_found' });

    const { entrants, cents } = await potFor(c);
    const pot = c.settled_at ? toCents(c.settled_pot) : cents;

    res.json({
      entrants,
      entry_fee:      fromCents(toCents(c.entry_fee)),
      guaranteed_pot: fromCents(toCents(c.guaranteed_pot)),
      pot:            fromCents(pot),
      settled:        !!c.settled_at,
      shares: { rank: Number(c.rank_share), risk: Number(c.risk_share),
                rookie: Number(c.rookie_share) },
      // So an entrant can see what a place is worth BEFORE paying to enter.
      projected: projectedTable({
        potCents: pot, entrants, rankShare: Number(c.rank_share),
      }).map((r) => ({ place: r.place, amount: fromCents(r.amountCents) })),
    });
  }));

  // ---- who won what -------------------------------------------------------
  app.get('/api/competitions/:id/payouts', wrap(async (req, res) => {
    res.json(await many(
      `SELECT po.category, po.rank, po.amount, po.basis, p.username
         FROM competition_payouts po
         JOIN competition_entries e ON e.id = po.entry_id
         JOIN profiles p ON p.id = e.user_id
        WHERE po.competition_id = $1
        ORDER BY po.category, po.rank`, [req.params.id]));
  }));

  // ---- my credits ---------------------------------------------------------
  app.get('/api/me/credits', requireAuth, wrap(async (req, res) => {
    res.json({
      balance: fromCents(await credits.balanceOf(req.auth.userId)),
      history: (await credits.historyFor(req.auth.userId)).map((h) => ({
        ...h, delta: fromCents(Number(h.delta)),
      })),
    });
  }));

  // ---- settle -------------------------------------------------------------
  // ADMIN ONLY.
  app.post('/api/competitions/:id/settle', requireAuth, requireAdmin,
    wrap(async (req, res) => {
      const r = await settleCompetition(req.params.id, {
        force: req.body?.force === true,
        actor: { userId: req.auth.userId, sessionId: req.auth.sessionId, ip: req.clientIp },
      });
      res.status(r.status).json(r.body);
    }));
}

/**
 * Settle one competition. Idempotent: re-running it is safe - the unique
 * index on competition_payouts rejects a second award for the same entry
 * and category, and the ledger's (user, reason, ref) index rejects a second
 * credit for the same payout. So a half-finished settlement can simply be
 * run again rather than unpicked by hand.
 *
 * actor = null means the scheduler did it; the audit row says "system".
 * Returns { status, body } so the route can pass it straight through.
 */
export async function settleCompetition(id, { force = false, actor = null } = {}) {
  const c = await one(
    `SELECT id, name, status, entry_fee, guaranteed_pot,
            rank_share, risk_share, rookie_share, settled_at
       FROM competitions WHERE id = $1`, [id]);
  if (!c) return { status: 404, body: { error: 'not_found' } };

  // A running competition must not be settled - the standings would be a snapshot of a race still
  // being run. force exists for the lab demo, and says so in the audit trail.
  if (c.status !== 'CLOSED' && !force)
    return { status: 409, body: { error: 'not_closed', status: c.status } };

  if (c.settled_at)
    return { status: 200, body: { already_settled: true, settled_at: c.settled_at } };

  const standings = await finalStandings(c.id);
  if (!standings.length)
    return { status: 409, body: { error: 'no_standings' } };

  const { cents: pot } = await potFor(c);
  const result = computeAwards({
    potCents:    pot,
    standings,
    rankShare:   Number(c.rank_share),
    riskShare:   Number(c.risk_share),
    rookieShare: Number(c.rookie_share),
  });

  const paid = await tx(async (client) => {
    const rows = [];
    for (const a of result.awards) {
      const po = await client.query(
        `INSERT INTO competition_payouts
           (competition_id, entry_id, category, rank, amount, basis)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (competition_id, entry_id, category) DO NOTHING
         RETURNING id, entry_id`,
        [c.id, a.entryId, a.category, a.rank,
         fromCents(a.amountCents), JSON.stringify(a.basis)]);

      // Already paid on an earlier run - skip rather than pay again.
      if (!po.rowCount) continue;

      const owner = await client.query(
        `SELECT user_id FROM competition_entries WHERE id = $1`, [a.entryId]);

      await credits.payAward(client, {
        userId:      owner.rows[0].user_id,
        payoutId:    po.rows[0].id,
        amountCents: a.amountCents,
        memo:        `${c.name} - ${a.category} #${a.rank}`,
      });
      rows.push({ entry_id: a.entryId, category: a.category,
                  rank: a.rank, amount: fromCents(a.amountCents) });
    }

    await client.query(
      `UPDATE competitions SET settled_at = now(), settled_pot = $2
        WHERE id = $1 AND settled_at IS NULL`,
      [c.id, fromCents(pot)]);

    return rows;
  });

  await audit(AUDIT.RESPONDER_ACTION, {
    severity: 'high', userId: actor?.userId ?? null, sessionId: actor?.sessionId ?? null,
    ip: actor?.ip ?? null, subject: `competition:${c.id}`,
    detail: { action: 'settle', by: actor ? 'admin' : 'system', forced: force,
              pot: fromCents(pot), awards: paid.length,
              unallocated: fromCents(result.unallocatedCents) },
  });

  return { status: 200, body: {
    pot: fromCents(pot),
    awards: paid,
    unallocated: fromCents(result.unallocatedCents),
  } };
}
