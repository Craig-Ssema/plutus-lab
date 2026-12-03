// Invite codes for the public link. Requests from the public site need a code to sign up,
// and the seeded demo accounts can't sign in from outside.

import { one, query } from './db.js';

export const isPublic = (req) => req.get('x-plutus-public') === '1';

/** True for the seeded lab accounts that must never sign in from outside. */
export const isLabOnlyEmail = (email) => /@(bots\.)?plutus\.invalid$/i.test(String(email || ''));

const CODE_RE = /^[A-Z0-9]{8,24}$/;

/**
 * Take one use of a code. Returns the code if it was valid (and counts it),
 * or null. The check and the count are one UPDATE, so two people using the
 * last place on a code at once cannot both get in.
 */
export async function claimInvite(raw) {
  const code = String(raw || '').trim().toUpperCase().replace(/[\s-]/g, '');
  if (!CODE_RE.test(code)) return null;
  const r = await one(
    `UPDATE invite_codes SET uses = uses + 1
      WHERE code = $1 AND NOT disabled AND uses < max_uses
        AND (expires_at IS NULL OR expires_at > now())
      RETURNING code`, [code]);
  return r?.code || null;
}

/** Give a use back (the sign-up failed after the code was claimed). */
export async function releaseInvite(code) {
  if (code) await query(`UPDATE invite_codes SET uses = greatest(uses - 1, 0) WHERE code = $1`, [code]);
}

export async function recordInviteUse(code, userId) {
  if (code && userId)
    await query(`INSERT INTO invite_uses (code, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [code, userId]);
}
