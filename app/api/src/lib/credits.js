// Credit ledger for competition entry fees and prizes (play credits, not money).
// Balances are always the sum of ledger rows, and every charge or payout is idempotent.

import { one, many, query, tx } from './db.js';

// UNITS: every `delta` in credit_ledger is in CENTS, like every other money figure that crosses
// prizes.js.
export const SIGNUP_GRANT_CENTS = 1000_00;   // 1,000 credits

export async function balanceOf(userId) {
  const r = await one(
    `SELECT coalesce(sum(delta), 0) AS bal FROM credit_ledger WHERE user_id = $1`,
    [userId]);
  return Number(r?.bal ?? 0);
}

export function historyFor(userId, limit = 50) {
  return many(
    `SELECT delta, reason, ref, memo, created_at
       FROM credit_ledger WHERE user_id = $1
      ORDER BY created_at DESC, id DESC LIMIT $2`,
    [userId, limit]);
}

/**
 * Append a ledger row.
 *
 * `ref` makes the write idempotent: the same (user, reason, ref) can only
 * land once. Returns false when the row already existed, which callers
 * should treat as success - it means the thing was already done.
 */
export async function post(client, { userId, delta, reason, ref = null, memo = null }) {
  const q = client ? client.query.bind(client) : query;
  const r = await q(
    `INSERT INTO credit_ledger (user_id, delta, reason, ref, memo)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [userId, delta, reason, ref, memo]);
  return r.rowCount > 0;
}

export function grantSignupCredits(userId) {
  // ref is the user id, so this can only ever happen once per account even
  // if registration is retried.
  return post(null, {
    userId, delta: SIGNUP_GRANT_CENTS, reason: 'signup_grant', ref: userId,
    memo: 'Welcome credits',
  });
}

/**
 * Charge a competition entry fee.
 *
 * The balance check and the write happen in ONE transaction with the row
 * locked, or two concurrent joins both read the old balance and both
 * succeed - the classic double-spend. FOR UPDATE on the user's rows is what
 * serialises them.
 */
export async function chargeEntryFee(client, { userId, competitionId, feeCents }) {
  if (feeCents <= 0) return { ok: true, charged: 0 };

  // Lock the USER row, then read the balance.
  await client.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]);

  const cur = await client.query(
    `SELECT coalesce(sum(delta), 0) AS bal FROM credit_ledger WHERE user_id = $1`,
    [userId]);
  const bal = Number(cur.rows[0].bal);

  if (bal < feeCents) return { ok: false, reason: 'insufficient_credits', balance: bal };

  await client.query(
    `INSERT INTO credit_ledger (user_id, delta, reason, ref, memo)
     VALUES ($1,$2,'entry_fee',$3,$4) ON CONFLICT DO NOTHING`,
    [userId, -feeCents, competitionId, 'Competition entry']);

  return { ok: true, charged: feeCents, balance: bal - feeCents };
}

/**
 * Pay one award. Idempotent on the payout row's id.
 *
 * The payout row is written first and the ledger row references it, so a
 * crash between the two leaves a payout with no credit - visible and
 * fixable - rather than credits with no explanation.
 */
export async function payAward(client, { userId, payoutId, amountCents, memo }) {
  return post(client, {
    userId, delta: amountCents, reason: 'prize', ref: payoutId, memo,
  });
}

/** Total credits in circulation - the number that must never drift. */
export async function circulation() {
  const r = await one(`SELECT coalesce(sum(delta),0) AS total FROM credit_ledger`);
  return Number(r?.total ?? 0);
}

export { tx };
