// Joining competitions. The starting balance comes from the competition, and the entry
// fee and wallet are created in one transaction.

import { one, tx } from '../lib/db.js';
import { audit, AUDIT } from '../lib/audit.js';
import * as credits from '../lib/credits.js';
import { toCents, fromCents } from '../lib/prizes.js';

export function mountCompetitions(app, { requireAuth, wrap }) {
  app.post('/api/competitions/:id/join', requireAuth, wrap(async (req, res) => {
    const c = await one(
      `SELECT id, name, status, starting_balance, max_participants, ends_at,
              entry_fee, visibility, created_by, invited_user_id
         FROM competitions WHERE id = $1`, [req.params.id]);
    if (!c || c.status === 'DRAFT') return res.status(404).json({ error: 'not_found' });

    // A private duel admits exactly its two players.
    if (c.visibility === 'PRIVATE' &&
        ![c.created_by, c.invited_user_id].includes(req.auth.userId)) {
      await audit(AUDIT.AUTHZ_DENIED, {
        severity: 'medium', userId: req.auth.userId, sessionId: req.auth.sessionId,
        ip: req.clientIp, subject: `competition:${c.id}`,
        detail: { action: 'join', reason: 'private_competition' },
      });
      return res.status(404).json({ error: 'not_found' });
    }

    // OPEN and RUNNING both accept entries: joining a running competition late is allowed and simply
    // means less time, which the return figure already reflects.
    if (!['OPEN', 'RUNNING'].includes(c.status))
      return res.status(409).json({ error: 'not_accepting_entries', status: c.status });

    const existing = await one(
      `SELECT id, disqualified FROM competition_entries
        WHERE competition_id = $1 AND user_id = $2`, [c.id, req.auth.userId]);
    if (existing) {
      // Not an error worth shouting about - the UI can land here on a double click - but a disqualified
      // entrant must not get a fresh wallet by rejoining, which is why this checks rather than
      // upserting.
      if (existing.disqualified)
        return res.status(409).json({ error: 'disqualified' });
      return res.status(200).json({ entry_id: existing.id, already_entered: true });
    }

    const feeCents = toCents(c.entry_fee || 0);

    let entry;
    try {
      // Tx hands back the pg CLIENT, not a query function - so it is client.query(...), not client(...).
      entry = await tx(async (client) => {
        if (c.max_participants) {
          // Counted inside the transaction: outside it, two people joining
          // at once both see one seat free and both take it.
          const n = await client.query(
            `SELECT count(*)::int AS n FROM competition_entries
              WHERE competition_id = $1`, [c.id]);
          if (n.rows[0].n >= c.max_participants)
            throw Object.assign(new Error('full'), { code: 'FULL' });
        }

        const charge = await credits.chargeEntryFee(client, {
          userId: req.auth.userId, competitionId: c.id, feeCents,
        });
        if (!charge.ok)
          throw Object.assign(new Error('poor'), {
            code: 'NO_CREDITS', balance: charge.balance });

        const e = await client.query(
          `INSERT INTO competition_entries (competition_id, user_id)
           VALUES ($1,$2) RETURNING id, joined_at`, [c.id, req.auth.userId]);

        // Starting_balance from the COMPETITION row.
        await client.query(
          `INSERT INTO competition_wallets (entry_id, cash) VALUES ($1,$2)`,
          [e.rows[0].id, c.starting_balance]);

        return e.rows[0];
      });
    } catch (err) {
      if (err.code === 'FULL') return res.status(409).json({ error: 'competition_full' });
      if (err.code === 'NO_CREDITS')
        return res.status(402).json({ error: 'insufficient_credits',
                                      balance: fromCents(err.balance || 0),
                                      entry_fee: fromCents(feeCents) });
      // 23505 = unique_violation: someone joined twice concurrently. The
      // constraint did its job; report it as the harmless case it is.
      if (err.code === '23505') {
        const again = await one(
          `SELECT id FROM competition_entries
            WHERE competition_id = $1 AND user_id = $2`, [c.id, req.auth.userId]);
        return res.status(200).json({ entry_id: again?.id, already_entered: true });
      }
      throw err;
    }

    await audit(AUDIT.COMPETITION_JOIN, {
      severity: 'low', userId: req.auth.userId, sessionId: req.auth.sessionId,
      ip: req.clientIp, subject: `competition:${c.id}`,
      detail: { entry_id: entry.id, starting_balance: String(c.starting_balance) },
    });

    res.status(201).json({
      entry_id: entry.id,
      joined_at: entry.joined_at,
      starting_balance: c.starting_balance,
    });
  }));
}
