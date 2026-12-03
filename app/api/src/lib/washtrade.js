// Detects wash trading: two entries repeatedly trading the same symbol in opposite
// directions within seconds. Flagged pairs are reported for review.

import { query } from './db.js';
import { audit, AUDIT } from './audit.js';

export const MIRROR_WINDOW_S = 10;
export const SIZE_TOLERANCE  = 0.10;   // |qa - qb| <= 10% of the larger
export const REPEAT          = 3;
export const LOOKBACK_S      = 600;
const COOLDOWN_MS = LOOKBACK_S * 1000; // one event per pair per lookback

const flagged = new Map();             // "entryA|entryB" -> last flag time

// For the order just filled: every OTHER entry in the same competition that mirrored it, and for
// each such partner how many of this entry's recent fills it has mirrored in the lookback, and
// whether they share an address.
const SQL = `
WITH me AS (
  SELECT o.id, o.entry_id, o.symbol, o.side, o.quantity, o.submitted_at,
         o.submitted_ip, e.competition_id, e.user_id
    FROM competition_orders o
    JOIN competition_entries e ON e.id = o.entry_id
   WHERE o.id = $1 AND o.status = 'FILLED'
), partners AS (
  SELECT DISTINCT o2.entry_id, e2.user_id
    FROM me
    JOIN competition_orders o2
      ON o2.symbol = me.symbol AND o2.status = 'FILLED' AND o2.side <> me.side
     AND o2.submitted_at BETWEEN me.submitted_at - make_interval(secs => $2)
                             AND me.submitted_at
     AND abs(o2.quantity - me.quantity) <= $3 * greatest(o2.quantity, me.quantity)
    JOIN competition_entries e2
      ON e2.id = o2.entry_id AND e2.competition_id = me.competition_id
     AND e2.id <> me.entry_id
)
SELECT me.competition_id, me.entry_id, me.user_id, me.symbol,
       p.entry_id AS partner_entry, p.user_id AS partner_user,
       (SELECT count(*) FROM competition_orders a
         WHERE a.entry_id = me.entry_id AND a.status = 'FILLED'
           AND a.submitted_at > now() - make_interval(secs => $4)
           AND EXISTS (
             SELECT 1 FROM competition_orders b
              WHERE b.entry_id = p.entry_id AND b.status = 'FILLED'
                AND b.symbol = a.symbol AND b.side <> a.side
                AND b.submitted_at BETWEEN a.submitted_at - make_interval(secs => $2)
                                       AND a.submitted_at + make_interval(secs => $2)
                AND abs(b.quantity - a.quantity) <= $3 * greatest(a.quantity, b.quantity))
       )::int AS mirrors,
       (me.submitted_ip IS NOT NULL AND EXISTS (
          SELECT 1 FROM competition_orders c
           WHERE c.entry_id = p.entry_id AND c.submitted_ip = me.submitted_ip
             AND c.submitted_at > now() - make_interval(secs => $4))) AS shared_ip
  FROM me CROSS JOIN partners p`;

/**
 * Check one freshly FILLED order. Emits abuse.wash_trade once per pair per
 * lookback when the pair crosses REPEAT. Never throws.
 */
export async function checkWashTrade(orderId, ctx = {}) {
  try {
    const { rows } = await query(SQL, [orderId, MIRROR_WINDOW_S, SIZE_TOLERANCE, LOOKBACK_S]);
    const now = Date.now();
    for (const r of rows) {
      if (r.mirrors < REPEAT) continue;
      const key = [r.entry_id, r.partner_entry].sort().join('|');
      if (now - (flagged.get(key) ?? 0) < COOLDOWN_MS) continue;
      flagged.set(key, now);
      await audit(AUDIT.WASH_TRADE, {
        severity: r.shared_ip ? 'high' : 'medium',
        userId: ctx.userId ?? r.user_id, sessionId: ctx.sessionId ?? null,
        ip: ctx.ip ?? null, subject: r.competition_id,
        detail: {
          symbol: r.symbol, mirrors: r.mirrors, repeat: REPEAT,
          windowS: MIRROR_WINDOW_S, lookbackS: LOOKBACK_S,
          entries: [r.entry_id, r.partner_entry],
          partnerUser: r.partner_user, sharedIp: r.shared_ip,
          note: 'opposite-side same-symbol fills by two entries, repeatedly - flagged for review, not acted on',
        },
      });
    }
  } catch (err) {
    console.error('[washtrade] check failed for order %s: %s', orderId, err.message);
  }
}
