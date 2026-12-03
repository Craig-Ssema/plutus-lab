// Server-side price refresh from keyless providers (CoinGecko, then Kraken).
// The browser reads /api/markets; if every provider fails, the last real price is kept and marked stale.

import { query, many } from './db.js';

const TIMEOUT_MS = 8000;

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      headers: { 'user-agent': 'plutus-lab/1.0' },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

// symbol -> id at each provider
const COINS = {
  BTC:  { gecko: 'bitcoin',      kraken: 'XBTUSD',  cap: 'bitcoin'   },
  ETH:  { gecko: 'ethereum',     kraken: 'ETHUSD',  cap: 'ethereum'  },
  SOL:  { gecko: 'solana',       kraken: 'SOLUSD',  cap: 'solana'    },
  LINK: { gecko: 'chainlink',    kraken: 'LINKUSD', cap: 'chainlink' },
  DOT:  { gecko: 'polkadot',     kraken: 'DOTUSD',  cap: 'polkadot'  },
  AVAX: { gecko: 'avalanche-2',  kraken: 'AVAXUSD', cap: 'avalanche' },
  ADA:  { gecko: 'cardano',      kraken: 'ADAUSD',  cap: 'cardano'   },
  DOGE: { gecko: 'dogecoin',     kraken: 'XDGUSD',  cap: 'dogecoin'  },
};

// --- provider 1: CoinGecko. One call for every symbol, with 24h change. ----
async function fromCoinGecko(symbols) {
  const ids = symbols.map((s) => COINS[s].gecko).join(',');
  const j = await getJson(
    'https://api.coingecko.com/api/v3/simple/price' +
    `?ids=${ids}&vs_currencies=usd&include_24hr_change=true&include_market_cap=true`);
  const out = {};
  for (const s of symbols) {
    const row = j[COINS[s].gecko];
    if (row?.usd) {
      out[s] = {
        price: row.usd,
        change24h: row.usd_24h_change ?? null,
        marketCap: row.usd_market_cap ?? null,
      };
    }
  }
  return out;
}

// --- provider 2: Kraken. One call for every symbol, no key, very reliable --
async function fromKraken(symbols) {
  const pairs = symbols.map((s) => COINS[s].kraken).join(',');
  const j = await getJson(`https://api.kraken.com/0/public/Ticker?pair=${pairs}`);
  if (j.error?.length && !j.result) throw new Error(j.error.join(','));
  const out = {};
  for (const s of symbols) {
    // Kraken renames pairs (XBTUSD -> XXBTZUSD), so match on a substring of
    // the base rather than assuming the key we asked for comes back.
    const base = COINS[s].kraken.replace('USD', '');
    const key = Object.keys(j.result || {}).find(
      (k) => k.includes(base) || k.includes(base.replace('X', '')));
    const r = key ? j.result[key] : null;
    if (r?.c?.[0]) {
      const price = Number(r.c[0]);
      const open  = Number(r.o);
      out[s] = {
        price,
        change24h: open ? ((price - open) / open) * 100 : null,
        marketCap: null,       // Kraken does not publish it; keep the old one
      };
    }
  }
  return out;
}

// --- provider 3: Coinbase. Simple spot price, one call per symbol. --------
async function fromCoinbase(symbols) {
  const out = {};
  await Promise.all(symbols.map(async (s) => {
    try {
      const j = await getJson(`https://api.coinbase.com/v2/prices/${s}-USD/spot`);
      const p = Number(j?.data?.amount);
      if (p) out[s] = { price: p, change24h: null, marketCap: null };
    } catch { /* this symbol just misses */ }
  }));
  return out;
}

const PROVIDERS = [
  ['coingecko', fromCoinGecko],
  ['kraken',    fromKraken],
  ['coinbase',  fromCoinbase],
];

/**
 * Fetch every symbol, walking the provider chain until all are covered.
 *
 * A provider that answers for SOME symbols is used for those, and the
 * remainder fall through to the next one - a partial answer is still worth
 * having, and CoinGecko in particular often returns most of the list.
 */
export async function fetchLivePrices(symbols = Object.keys(COINS)) {
  const merged = {};
  const used = {};
  const errors = [];

  for (const [name, fn] of PROVIDERS) {
    const missing = symbols.filter((s) => !merged[s]);
    if (!missing.length) break;
    try {
      const got = await fn(missing);
      for (const [sym, v] of Object.entries(got)) {
        if (!merged[sym] && Number.isFinite(v.price) && v.price > 0) {
          merged[sym] = v;
          used[sym] = name;
        }
      }
    } catch (err) {
      errors.push(`${name}: ${err.message}`);
    }
  }

  return { prices: merged, providerUsed: used, errors };
}

/**
 * Write fetched prices into `assets`.
 *
 * market_cap is only overwritten when the provider actually supplied one -
 * Kraken and Coinbase do not, and replacing a real market cap with null
 * would make the Markets page worse every time CoinGecko was rate-limited.
 */
export async function refreshPrices() {
  const symbols = (await many(`SELECT symbol FROM assets`)).map((r) => r.symbol)
    .filter((s) => COINS[s]);
  if (!symbols.length) return { updated: 0, errors: ['no known symbols in assets'] };

  const { prices, providerUsed, errors } = await fetchLivePrices(symbols);
  let updated = 0;

  for (const [sym, v] of Object.entries(prices)) {
    await query(
      `UPDATE assets
          SET price = $2,
              change_24h_percent = COALESCE($3, change_24h_percent),
              market_cap_usd     = COALESCE($4, market_cap_usd),
              updated_at = now()
        WHERE symbol = $1`,
      [sym, v.price, v.change24h, v.marketCap]);
    updated++;
  }

  return { updated, providerUsed, errors, symbols: symbols.length };
}

/**
 * Refresh on a timer.
 *
 * 90 seconds: fast enough that the number on screen is current, slow enough
 * that the keyless providers do not rate-limit us. The browser polls OUR
 * api, so this interval is the only load any exchange ever sees from the
 * lab, no matter how many people have the page open.
 */
export function startPriceJob(intervalMs = 90_000) {
  let running = false;

  const tick = async () => {
    if (running) return;              // a slow fetch must not overlap itself
    running = true;
    try {
      const r = await refreshPrices();
      if (r.updated) {
        const mix = Object.entries(
          Object.values(r.providerUsed).reduce((a, p) => {
            a[p] = (a[p] || 0) + 1; return a;
          }, {})).map(([k, n]) => `${k} x${n}`).join(', ');
        console.log('[prices] updated %d/%d  (%s)', r.updated, r.symbols, mix);
      } else {
        console.warn('[prices] NO prices updated: %s', (r.errors || []).join(' | '));
      }
    } catch (err) {
      // Never throw out of the timer: a failed refresh must leave the last
      // real price in place, not take the API down.
      console.error('[prices] refresh failed:', err.message);
    } finally {
      running = false;
    }
  };

  tick();                              // once at startup, do not wait 90s
  const timer = setInterval(tick, intervalMs);
  return { stop: () => clearInterval(timer), tick };
}
