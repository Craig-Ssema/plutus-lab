// Server-side paper trading for the main wallet. The client says what to buy or sell; the
// server sets the price, fee and balance, and refuses stale quotes or tampered requests.

import { pool, many } from './db.js';
import { audit, AUDIT } from './audit.js';
import { STARTING_BALANCE } from './performance.js';

export const FEE_RATE = 0.001;                   // 0.1 %, as the old browser wallet charged
const KINDS = ['market', 'limit', 'stop', 'auto_stop', 'auto_take'];
const FORBIDDEN = ['price', 'fill_price', 'fee', 'cash', 'balance', 'total', 'wallet', 'user_id'];
const STALE_MS = { crypto: 10 * 60 * 1000, stock: 4 * 24 * 3600 * 1000 };
const EPS = 1e-9;

function reached(kind, side, px, trig) {
  if (kind === 'market') return true;
  if (kind === 'limit') return side === 'buy' ? px <= trig : px >= trig;
  if (kind === 'stop') return side === 'buy' ? px >= trig : px <= trig;
  if (kind === 'auto_stop') return side === 'sell' && px <= trig;     // stop-loss
  if (kind === 'auto_take') return side === 'sell' && px >= trig;     // take-profit
  return false;
}

export async function placeMainOrder({ userId, sessionId, ip, body }) {
  const b = body && typeof body === 'object' ? body : {};
  const forged = FORBIDDEN.filter((k) => Object.prototype.hasOwnProperty.call(b, k));
  if (forged.length) {
    await audit(AUDIT.WALLET_TAMPER, { severity: 'high', userId, sessionId, ip, subject: 'main-order',
      detail: { fields: forged, note: 'client tried to set server-owned order fields' } });
    return { ok: false, status: 400, reason: `the server sets the price, fee and balance - remove: ${forged.join(', ')}` };
  }
  const side = b.side === 'sell' ? 'sell' : b.side === 'buy' ? 'buy' : null;
  const symbol = String(b.symbol || '').toUpperCase().slice(0, 12);
  const qty = Number(b.quantity);
  const kind = KINDS.includes(b.kind) ? b.kind : 'market';
  const trig = b.trigger_price == null ? null : Number(b.trigger_price);
  if (!side) return { ok: false, status: 400, reason: 'side must be buy or sell' };
  if (!/^[A-Z0-9.]{1,12}$/.test(symbol)) return { ok: false, status: 400, reason: 'unknown symbol' };
  if (!Number.isFinite(qty) || qty <= 0 || qty > 1e9) return { ok: false, status: 400, reason: 'quantity must be a positive number' };
  if (kind !== 'market' && (!Number.isFinite(trig) || trig <= 0)) return { ok: false, status: 400, reason: `${kind} orders need a trigger price` };
  if (kind.startsWith('auto_') && side !== 'sell') return { ok: false, status: 400, reason: 'stop-loss / take-profit orders are sells' };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('main-orders:' || $1))", [userId]);

    const a = (await client.query(
      'SELECT id, symbol, name, type, price, updated_at FROM assets WHERE symbol = $1', [symbol])).rows[0];
    if (!a) { await client.query('ROLLBACK'); return { ok: false, status: 404, reason: 'unknown symbol' }; }
    const px = Number(a.price);
    const age = Date.now() - new Date(a.updated_at).getTime();
    if (!(px > 0) || age > (STALE_MS[a.type] ?? STALE_MS.crypto)) {
      await client.query('ROLLBACK');
      await audit(AUDIT.ORDER_STALE_QUOTE, { severity: 'low', userId, sessionId, ip, subject: symbol,
        detail: { book: 'main', age_s: Math.round(age / 1000) } });
      return { ok: false, status: 409, reason: `no fresh price for ${symbol} right now - try again shortly` };
    }
    if (!reached(kind, side, px, trig)) {
      await client.query('ROLLBACK');
      return { ok: false, status: 409, reason: `price not reached: ${symbol} is ${px}, your ${kind} is ${trig}. `
        + 'Resting orders are not supported yet, so it was not placed.' };
    }

    const w = (await client.query(
      `SELECT COALESCE(SUM(CASE WHEN type = 'buy' THEN -(price * amount + fee) ELSE price * amount - fee END), 0) AS delta,
              COALESCE(SUM(CASE WHEN asset_id = $2 THEN CASE WHEN type = 'buy' THEN amount ELSE -amount END ELSE 0 END), 0) AS held
         FROM orders WHERE user_id = $1`, [userId, a.id])).rows[0];
    const cash = STARTING_BALANCE + Number(w.delta);
    const held = Number(w.held);
    const cost = px * qty;
    const fee = Math.round(cost * FEE_RATE * 1e8) / 1e8;

    if (side === 'buy' && cost + fee > cash + EPS) {
      await client.query('ROLLBACK');
      return { ok: false, status: 409, reason: `not enough cash: this needs $${(cost + fee).toFixed(2)} including the 0.1% fee, you have $${cash.toFixed(2)}` };
    }
    if (side === 'sell' && qty > held + EPS) {
      await client.query('ROLLBACK');
      await audit(AUDIT.ORDER_REJECTED, { severity: 'low', userId, sessionId, ip, subject: symbol,
        detail: { book: 'main', reason: 'sell more than held', held, qty } });
      return { ok: false, status: 409, reason: `you hold ${held} ${symbol}, so you cannot sell ${qty}` };
    }

    const o = (await client.query(
      `INSERT INTO orders (asset_id, user_id, type, price, amount, fee, order_kind, trigger_price)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, created_at`, [a.id, userId, side, px, qty, fee, kind, trig])).rows[0];
    // The public tape (/api/tape, Trade "Recent fills") reads trades, not orders.
    // Same transaction, so a fill is on the tape exactly when it is in the ledger.
    await client.query(
      'INSERT INTO trades (asset_id, price, amount, taker_order_id, created_at) VALUES ($1, $2, $3, $4, $5)',
      [a.id, px, qty, o.id, o.created_at]);
    await client.query('COMMIT');
    const cashAfter = side === 'buy' ? cash - cost - fee : cash + cost - fee;
    return { ok: true, status: 201, order: { id: o.id, at: o.created_at, side, symbol, name: a.name, quantity: qty,
      price: px, fee, kind, trigger_price: trig, total: side === 'buy' ? cost + fee : cost - fee }, cash: cashAfter };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* already gone */ }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The portfolio from the ledger: cash, each holding with its average cost
 * (average-cost method: a sell removes cost in proportion), realized P&L,
 * fees, and today's move from each asset's 24 h change.
 */
export async function portfolioFor(userId) {
  const orders = await many(
    `SELECT a.symbol, o.type, o.amount::float8 AS qty, o.price::float8 AS px, o.fee::float8 AS fee
       FROM orders o JOIN assets a ON a.id = o.asset_id
      WHERE o.user_id = $1 ORDER BY o.created_at, o.id`, [userId]);
  const book = new Map();
  let cash = STARTING_BALANCE, realized = 0, fees = 0;
  // Net quantity, never clamped.
  for (const o of orders) {
    const h = book.get(o.symbol) || { qty: 0, cost: 0 };
    fees += o.fee;
    if (o.type === 'buy') {
      cash -= o.qty * o.px + o.fee;
      let q = o.qty;
      if (h.qty < -EPS) {                                  // buying back a legacy short
        const cover = Math.min(q, -h.qty);
        const shortAvg = h.cost / h.qty;                   // both negative -> the price it was sold at
        realized += cover * (shortAvg - o.px);
        h.cost += cover * shortAvg; h.qty += cover; q -= cover;
      }
      if (q > EPS) { h.qty += q; h.cost += q * o.px + o.fee; }   // the buy fee is part of the cost basis
      else realized -= o.fee;                                    // a pure buy-back: the fee is a cost now
    } else {
      cash += o.qty * o.px - o.fee;
      const covered = Math.min(o.qty, Math.max(h.qty, 0));
      const avg = h.qty > EPS ? h.cost / h.qty : 0;
      realized += covered * (o.px - avg) - o.fee;
      h.cost -= avg * covered; h.qty -= covered;
      const short = o.qty - covered;                        // only in pre-engine orders
      if (short > EPS) { h.qty -= short; h.cost -= short * o.px; }
    }
    if (Math.abs(h.qty) < EPS) { h.qty = 0; h.cost = 0; }
    book.set(o.symbol, h);
  }
  const syms = [...book.entries()].filter(([, h]) => Math.abs(h.qty) > EPS).map(([s]) => s);
  const prices = syms.length ? await many(
    `SELECT symbol, name, type, price::float8 AS price, change_24h_percent::float8 AS ch FROM assets WHERE symbol = ANY($1)`, [syms]) : [];
  const holdings = prices.map((p) => {
    const h = book.get(p.symbol);
    const value = h.qty * p.price;
    const today = p.ch == null ? null : value - value / (1 + p.ch / 100);
    return { symbol: p.symbol, name: p.name, type: p.type, quantity: h.qty, avg_cost: h.cost / h.qty, price: p.price,
             value, unrealized: value - h.cost,
             unrealized_pct: Math.abs(h.cost) > 0 ? ((value - h.cost) / Math.abs(h.cost)) * 100 : null,
             today, change_24h_percent: p.ch, short: h.qty < 0 };
  }).sort((x, y) => y.value - x.value);
  const invested = holdings.reduce((s, h) => s + h.value, 0);
  const equity = cash + invested;
  for (const h of holdings) h.weight = equity > 0 ? (h.value / equity) * 100 : 0;
  const today = holdings.reduce((s, h) => s + (h.today || 0), 0);
  return { start: STARTING_BALANCE, cash, invested, equity, total_pnl: equity - STARTING_BALANCE,
           total_pnl_pct: ((equity - STARTING_BALANCE) / STARTING_BALANCE) * 100, today,
           today_pct: equity - today > 0 ? (today / (equity - today)) * 100 : 0,
           realized_pnl: realized, fees_paid: fees, order_count: orders.length, fee_rate: FEE_RATE, holdings };
}
