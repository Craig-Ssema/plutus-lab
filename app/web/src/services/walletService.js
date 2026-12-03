// Paper-trading wallet, cached for the UI. Orders are placed on the server, which sets
// the price, fee and balance; this module only sends orders and reads the results.

import { apiCall, onSessionChange } from '@/lib/labClient';
import { notifyTradeExecution } from './notificationService';

export const INITIAL_BALANCE = 100000;
const FRESH_MS = 3000;

// The old local wallet is retired: remove it so nothing reads a stale balance.
try { localStorage.removeItem('plutus_wallet'); } catch { /* private mode */ }

const empty = () => ({
  loaded: false, cash: 0, holdings: {}, transactions: [], totalValue: 0, holdingsValue: 0,
  totalPnL: 0, totalPnLPercent: 0, today: 0, todayPercent: 0, realizedPnL: 0, feesPaid: 0, feeRate: 0.001,
});

let cache = empty();
let fetchedAt = 0;
let inflight = null;
let generation = 0;                 // bumps on sign-in/out so a late reply for the old user is dropped

onSessionChange(() => { generation += 1; cache = empty(); fetchedAt = 0; inflight = null; });

const n = (v) => (v == null ? 0 : Number(v));

// Replay the ledger oldest-first so every sell carries the P&L it realized
// (average cost, fees included) - the history page and the stats filter on it.
function toTransactions(orders) {
  const pos = {};                                         // symbol -> {qty, cost}
  const out = [];
  for (const o of [...orders].reverse()) {
    const qty = n(o.amount), price = n(o.price), fee = n(o.fee), gross = qty * price;
    const p = (pos[o.symbol] ||= { qty: 0, cost: 0 });
    const tx = {
      id: String(o.id), type: o.type === 'sell' ? 'SELL' : 'BUY', symbol: o.symbol, name: o.name,
      quantity: qty, price, total: gross, fee, kind: o.order_kind || 'market',
      triggerPrice: o.trigger_price == null ? null : n(o.trigger_price), timestamp: o.created_at,
    };
    if (tx.type === 'BUY') {
      p.qty += qty; p.cost += gross + fee;
      tx.totalCost = gross + fee;
    } else {
      const avg = p.qty > 0 ? p.cost / p.qty : price;
      const basis = avg * qty;
      tx.netRevenue = gross - fee;
      tx.pnl = tx.netRevenue - basis;
      tx.pnlPercent = basis > 0 ? (tx.pnl / basis) * 100 : 0;
      p.qty = Math.max(0, p.qty - qty); p.cost = p.qty > 0 ? Math.max(0, p.cost - basis) : 0;
    }
    out.push(tx);
  }
  return out.reverse();                                   // newest first, like before
}

function toWallet(pf, orders) {
  const holdings = {};
  for (const h of pf.holdings || []) {
    holdings[h.symbol] = {
      symbol: h.symbol, name: h.name, type: h.type, quantity: n(h.quantity),
      avgPrice: n(h.avg_cost), totalCost: n(h.avg_cost) * n(h.quantity), currentPrice: n(h.price),
      currentValue: n(h.value), pnl: n(h.unrealized), pnlPercent: h.unrealized_pct == null ? 0 : n(h.unrealized_pct),
      priceChangePercent: n(h.change_24h_percent), weight: n(h.weight),
    };
  }
  return {
    loaded: true, cash: n(pf.cash), holdings, transactions: toTransactions(orders || []),
    holdingsValue: n(pf.invested), totalValue: n(pf.equity), start: n(pf.start) || INITIAL_BALANCE,
    totalPnL: n(pf.total_pnl), totalPnLPercent: n(pf.total_pnl_pct), today: n(pf.today), todayPercent: n(pf.today_pct),
    realizedPnL: n(pf.realized_pnl), feesPaid: n(pf.fees_paid), feeRate: n(pf.fee_rate) || 0.001,
    orderCount: n(pf.order_count), lastUpdated: new Date().toISOString(),
  };
}

/** Fetch the account from the server. Resolves to the wallet (or the last good one on error). */
export function refreshWallet({ force = false } = {}) {
  if (!force && cache.loaded && Date.now() - fetchedAt < FRESH_MS) return Promise.resolve(cache);
  if (inflight) return inflight;
  const gen = generation;
  inflight = (async () => {
    try {
      const [pf, od] = await Promise.all([apiCall('/api/me/portfolio'), apiCall('/api/me/orders?limit=1000')]);
      if (gen !== generation) return cache;               // signed out / switched user meanwhile
      if (pf.error || od.error) { cache = { ...cache, error: (pf.error || od.error).message }; return cache; }
      cache = toWallet(pf.data, od.data);
      fetchedAt = Date.now();
      try { window.dispatchEvent(new CustomEvent('plutus-wallet', { detail: cache })); } catch { /* SSR */ }
      return cache;
    } finally {
      if (gen === generation) inflight = null;
    }
  })();
  return inflight;
}

/** Last known wallet, synchronously. Kicks a refresh when stale; `loaded` is false until the first reply. */
export const getWallet = () => {
  if (!cache.loaded || Date.now() - fetchedAt >= FRESH_MS) refreshWallet().catch(() => {});
  return cache;
};

// The server sets prices: an order sends WHAT and HOW, never a price, fee or balance.
async function place(side, symbol, name, quantity, { kind = 'market', triggerPrice = null } = {}) {
  const body = { side, symbol, quantity: Number(quantity), kind };
  if (kind !== 'market') body.trigger_price = Number(triggerPrice);
  const before = cache.holdings[symbol];
  const { data, error } = await apiCall('/api/orders', { method: 'POST', body });
  if (error) return { success: false, error: error.message, status: error.status };
  const o = data.order;
  const wallet = await refreshWallet({ force: true });
  const tx = wallet.transactions.find((t) => t.id === String(o.id)) || {
    id: String(o.id), type: side.toUpperCase(), symbol, name: o.name || name, quantity: o.quantity, price: o.price,
    total: o.price * o.quantity, fee: o.fee, totalCost: o.total, netRevenue: o.total, timestamp: o.at,
  };
  if (side === 'sell' && tx.pnl == null && before) {
    tx.pnl = tx.netRevenue - before.avgPrice * o.quantity;
    tx.pnlPercent = before.avgPrice > 0 ? (tx.pnl / (before.avgPrice * o.quantity)) * 100 : 0;
  }
  notifyTradeExecution(side.toUpperCase(), symbol, o.quantity, o.price, o.total, side === 'sell' ? tx.pnl : null, o.fee);
  return { success: true, wallet, transaction: tx, order: o };
}

/** Buy at the server's price. `price` is ignored (kept for old call sites); opts: {kind, triggerPrice}. */
export const buyAsset = (symbol, name, quantity, _price, opts) => place('buy', symbol, name, quantity, opts);
/** Sell at the server's price. opts.kind: market | limit | stop | auto_stop | auto_take. */
export const sellAsset = (symbol, name, quantity, _price, opts) => place('sell', symbol, name, quantity, opts);

/** The server's numbers; marketData is no longer used (holdings are priced by the server). */
export const calculatePortfolioValue = () => getWallet();

export const getHoldingPnL = (symbol) => {
  const h = cache.holdings[symbol];
  if (!h) return null;
  return { currentValue: h.currentValue, pnl: h.pnl, pnlPercent: h.pnlPercent, costBasis: h.totalCost,
           quantity: h.quantity, avgPrice: h.avgPrice };
};

export const getTransactions = (limit = 50) => getWallet().transactions.slice(0, limit);
export const getHoldings = () => Object.values(getWallet().holdings);

export const getPortfolioSummary = () => {
  const w = getWallet();
  return {
    cash: w.cash, holdingsValue: w.holdingsValue, totalValue: w.totalValue, totalPnL: w.totalPnL,
    totalPnLPercent: w.totalPnLPercent, holdingsCount: Object.keys(w.holdings).length,
    transactionsCount: w.orderCount ?? w.transactions.length,
  };
};

export default {
  getWallet, refreshWallet, buyAsset, sellAsset, calculatePortfolioValue,
  getHoldingPnL, getTransactions, getHoldings, getPortfolioSummary,
};
