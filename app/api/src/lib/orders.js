// Competition order placement. The server owns the price and the balance; the request only
// carries symbol, side, quantity and order type, and anything else is logged as tampering.

import { tx, one } from './db.js';
import { audit, AUDIT } from './audit.js';
import { pricesFor } from './compclock.js';
import { checkWashTrade } from './washtrade.js';

// A quote older than this cannot fill.
export const MAX_QUOTE_AGE_MS = 5 * 60_000;

// Per-entry order rate limit. Over it is both abuse and a load problem.
const ORDER_WINDOW_MS = 60_000;
const ORDER_LIMIT = 30;
const recent = new Map();

function flooding(entryId) {
  const now = Date.now();
  const win = (recent.get(entryId) ?? []).filter((t) => now - t < ORDER_WINDOW_MS);
  win.push(now);
  recent.set(entryId, win);
  return win.length > ORDER_LIMIT;
}

/**
 * The server's own quote. Never the client's.
 * Live competitions read the feed; a REPLAY reads the candle that had closed
 * by the competition clock (lib/compclock.js), so nobody can buy at a price
 * from the replay's future.
 */
async function quote(comp, symbol) {
  const q = (await pricesFor(comp, [symbol])).get(symbol);
  return q ? { symbol, ...q } : null;
}

/** Record a rejection. Rejections are data - a run of them is somebody probing. */
async function reject(client, entryId, req, reason, ctx, severity = 'low') {
  await client.query(
    `INSERT INTO competition_orders
       (entry_id, symbol, side, quantity, order_type, limit_price,
        status, reject_reason, submitted_ip)
     VALUES ($1,$2,$3,$4,$5,$6,'REJECTED',$7,$8)`,
    [entryId, req.symbol, req.side, req.quantity, req.orderType,
     req.limitPrice ?? null, reason, ctx.ip ?? null]
  );
  await audit(AUDIT.ORDER_REJECTED, {
    severity, userId: ctx.userId, sessionId: ctx.sessionId, ip: ctx.ip,
    subject: `${req.symbol}:${req.side}`, detail: { reason },
  });
  return { ok: false, reason };
}

/**
 * Place an order. Follows the design doc's eight steps in order, and every
 * check runs INSIDE one transaction with the wallet row locked - otherwise
 * two concurrent orders each see the same balance and both pass a check that
 * only one of them should.
 */
export async function placeOrder({ competitionId, userId, sessionId, ip,
                                   symbol, side, quantity, orderType = 'MARKET',
                                   limitPrice = null, clientSentFields = [] }) {
  const req = { symbol, side, quantity, orderType, limitPrice };
  const ctx = { userId, sessionId, ip };

  // Step 0: a client that tried to state its own price
  // or balance is tampering, and the attempt IS the demo the doc asks for.
  if (clientSentFields.length) {
    await audit(AUDIT.WALLET_TAMPER, {
      severity: 'high', userId, sessionId, ip, subject: symbol,
      detail: { rejectedFields: clientSentFields,
                note: 'client attempted to supply server-owned values' },
    });
    return { ok: false, reason: 'client_supplied_server_owned_fields',
             fields: clientSentFields };
  }

  if (!['BUY', 'SELL'].includes(side)) return { ok: false, reason: 'bad_side' };
  const qty = Number(quantity);
  if (!(qty > 0)) return { ok: false, reason: 'bad_quantity' };

  const result = await tx(async (client) => {
    // Steps 2 and 3: the competition is RUNNING and in its window, and the caller has a live entry.
    const entry = await one(
      `SELECT e.id, e.disqualified, e.suspended_at,
              c.status, c.starts_at, c.ends_at, c.allowed_symbols,
              c.format, c.replay_from, c.replay_to
         FROM competition_entries e
         JOIN competitions c ON c.id = e.competition_id
        WHERE e.competition_id = $1 AND e.user_id = $2`,
      [competitionId, userId]
    );
    if (!entry) return { ok: false, reason: 'no_entry' };

    if (entry.status === 'CLOSED') {
      // The doc is explicit: an order for a CLOSED competition is either a
      // bug or an attack, and it is high severity either way.
      await reject(client, entry.id, req, 'competition closed', ctx, 'high');
      await audit(AUDIT.ORDER_AFTER_CLOSE, {
        severity: 'high', userId, sessionId, ip, subject: competitionId,
        detail: { symbol, side },
      });
      return { ok: false, reason: 'competition_closed' };
    }
    if (entry.status !== 'RUNNING')
      return reject(client, entry.id, req, `competition ${entry.status}`, ctx);

    const now = new Date();
    if (now < new Date(entry.starts_at) || now > new Date(entry.ends_at))
      return reject(client, entry.id, req, 'outside competition window', ctx);

    if (entry.disqualified)
      return reject(client, entry.id, req, 'entry disqualified', ctx, 'medium');

    // Set by the responder when an entry is contained (e.g. wash trading).
    if (entry.suspended_at)
      return reject(client, entry.id, req, 'entry suspended', ctx, 'medium');

    if (entry.allowed_symbols?.length && !entry.allowed_symbols.includes(symbol))
      return reject(client, entry.id, req, 'symbol not in competition', ctx);

    if (flooding(entry.id)) {
      await audit(AUDIT.ORDER_FLOOD, {
        severity: 'medium', userId, sessionId, ip, subject: String(entry.id),
        detail: { limit: ORDER_LIMIT, windowMs: ORDER_WINDOW_MS },
      });
      return reject(client, entry.id, req, 'order rate limit', ctx, 'medium');
    }

    // Step 4 and 5: the SERVER fetches the price, and refuses a stale one.
    const q = await quote(entry, symbol);
    if (!q) return reject(client, entry.id, req, 'unknown symbol', ctx);

    // A replay quote is stamped with the competition clock, so it is never
    // "stale" in wall-clock terms; the age check applies to live prices.
    const ageMs = q.asof ? Date.now() - new Date(q.asof).getTime() : Infinity;
    const isReplay = entry.format === 'REPLAY';
    if (!isReplay && ageMs > MAX_QUOTE_AGE_MS) {
      await audit(AUDIT.ORDER_STALE_QUOTE, {
        severity: 'medium', userId, sessionId, ip, subject: symbol,
        detail: { ageMs, maxMs: MAX_QUOTE_AGE_MS },
      });
      return reject(client, entry.id, req, 'price feed stale', ctx, 'medium');
    }

    const fillPrice = q.price;
    if (orderType === 'LIMIT') {
      const lim = Number(limitPrice);
      if (side === 'BUY' && fillPrice > lim)
        return reject(client, entry.id, req, 'limit not reached', ctx);
      if (side === 'SELL' && fillPrice < lim)
        return reject(client, entry.id, req, 'limit not reached', ctx);
    }

    // Step 6: lock the wallet, THEN check it. FOR UPDATE is what stops two
    // concurrent orders both passing a balance check only one can afford.
    const wallet = (await client.query(
      `SELECT cash FROM competition_wallets WHERE entry_id = $1 FOR UPDATE`,
      [entry.id])).rows[0];
    if (!wallet) return reject(client, entry.id, req, 'no wallet', ctx);

    const cash = Number(wallet.cash);
    const notional = qty * fillPrice;

    const holding = (await client.query(
      `SELECT quantity, avg_cost FROM competition_holdings
        WHERE entry_id = $1 AND symbol = $2 FOR UPDATE`,
      [entry.id, symbol])).rows[0];
    const heldQty = holding ? Number(holding.quantity) : 0;

    if (side === 'BUY' && notional > cash)
      return reject(client, entry.id, req, 'insufficient cash', ctx);
    if (side === 'SELL' && qty > heldQty + 1e-12)
      return reject(client, entry.id, req, 'insufficient holdings', ctx);

    // Step 7: order, wallet and holding move together or not at all.
    const order = (await client.query(
      `INSERT INTO competition_orders
         (entry_id, symbol, side, quantity, order_type, limit_price,
          status, submitted_at, filled_at, fill_price, price_source,
          price_asof, submitted_ip)
       VALUES ($1,$2,$3,$4,$5,$6,'FILLED',now(),now(),$7,$8,$9,$10)
       RETURNING id, filled_at`,
      [entry.id, symbol, side, qty, orderType, limitPrice,
       fillPrice, q.source, q.asof, ip ?? null])).rows[0];

    if (side === 'BUY') {
      await client.query(
        `UPDATE competition_wallets SET cash = cash - $2, updated_at = now()
          WHERE entry_id = $1`, [entry.id, notional]);
      // Weighted average cost on the way in, so a later sell knows what the
      // position cost without replaying every order.
      const newQty = heldQty + qty;
      const newAvg = holding
        ? (heldQty * Number(holding.avg_cost) + notional) / newQty
        : fillPrice;
      await client.query(
        `INSERT INTO competition_holdings (entry_id, symbol, quantity, avg_cost)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (entry_id, symbol)
         DO UPDATE SET quantity = $3, avg_cost = $4`,
        [entry.id, symbol, newQty, newAvg]);
    } else {
      await client.query(
        `UPDATE competition_wallets SET cash = cash + $2, updated_at = now()
          WHERE entry_id = $1`, [entry.id, notional]);
      await client.query(
        `UPDATE competition_holdings SET quantity = quantity - $3
          WHERE entry_id = $1 AND symbol = $2`, [entry.id, symbol, qty]);
      await client.query(
        `DELETE FROM competition_holdings
          WHERE entry_id = $1 AND symbol = $2 AND quantity <= 1e-12`,
        [entry.id, symbol]);
    }

    // Step 8: return the new balance. The client displays it and stores
    // nothing of its own.
    const after = (await client.query(
      `SELECT cash FROM competition_wallets WHERE entry_id = $1`,
      [entry.id])).rows[0];

    return {
      ok: true,
      orderId: order.id,
      filledAt: order.filled_at,
      symbol, side, quantity: qty,
      fillPrice,
      priceSource: q.source,
      priceAsof: q.asof,
      cash: Number(after.cash),
    };
  });

  // Wash-trade check AFTER commit: it reads other entries' committed fills,
  // and it must never be able to roll back the order it is observing.
  if (result?.ok) await checkWashTrade(result.orderId, ctx);
  return result;
}
