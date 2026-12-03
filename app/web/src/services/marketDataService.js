// Market data from our own API (/api/markets). The server fetches prices;
// the browser never calls exchanges directly.

const API = import.meta.env?.VITE_LAB_API || '';

// Anything older than this is called out in the UI rather than shown as live.
const STALE_AFTER_SECONDS = 15 * 60;

const cache = { data: null, timestamp: 0 };
const CACHE_MS = 20_000;   // the feed refreshes every 90s; this just stops
                           // several components racing each other on mount

// --- formatting (unchanged from the original) ------------------------------

const formatPrice = (price) => {
  if (price >= 1000) {
    return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  } else if (price >= 1) {
    return `$${price.toFixed(2)}`;
  } else {
    return `$${price.toFixed(6)}`;
  }
};

const formatMarketCap = (marketCap) => {
  if (!marketCap) return 'N/A';
  if (marketCap >= 1e12) return `$${(marketCap / 1e12).toFixed(2)}T`;
  if (marketCap >= 1e9)  return `$${(marketCap / 1e9).toFixed(2)}B`;
  if (marketCap >= 1e6)  return `$${(marketCap / 1e6).toFixed(2)}M`;
  return `$${marketCap.toLocaleString()}`;
};

export { formatPrice, formatMarketCap };

// --- the one fetch ---------------------------------------------------------

/**
 * Map an /api/markets row to the shape the components already expect.
 *
 * Note what is NOT invented here. The old fallback generated change_1h,
 * change_7d, volume, high/low and a sparkline with Math.random(), which is
 * why the Markets table showed a different 7-day change on every render.
 * Fields the backend does not supply are null, and the components show a
 * dash - an honest gap instead of a convincing lie.
 */
function mapRow(r) {
  const price = Number(r.price);
  const age = Number(r.age_seconds ?? 0);
  return {
    id: r.symbol.toLowerCase(),
    symbol: r.symbol,
    name: r.name || r.symbol,
    // From the row, not hardcoded: the assets table carries crypto AND
    // stocks, and the Markets page filters on this.
    type: r.type || 'crypto',
    price,
    price_formatted: formatPrice(price),
    change_24h_percent: r.change_24h_percent === null || r.change_24h_percent === undefined
      ? null : Number(r.change_24h_percent),
    change_24h: r.change_24h_percent === null || r.change_24h_percent === undefined
      ? null : price * (Number(r.change_24h_percent) / 100),
    // Not supplied by the feed. Null, not random.
    change_1h_percent: null,
    change_7d_percent: null,
    // Real: dollars traded - crypto the last 24 h, a stock its last session.
    volume_24h: r.volume_usd_24h === null || r.volume_usd_24h === undefined ? null : Number(r.volume_usd_24h),
    high_24h: null,
    low_24h: null,
    // Real: the last 24 hourly exchange closes + live price.
    sparkline: Array.isArray(r.sparkline) && r.sparkline.length >= 2 ? r.sparkline.map(Number) : null,
    // v3 Markets: 7 days of hourly closes (<= 48 points) + live price.
    spark7: Array.isArray(r.spark7) && r.spark7.length >= 2 ? r.spark7.map(Number) : null,
    market_cap_usd: r.market_cap_usd === null || r.market_cap_usd === undefined
      ? null : Number(r.market_cap_usd),
    market_cap_formatted: formatMarketCap(Number(r.market_cap_usd)),
    last_updated: r.updated_at,
    age_seconds: age,
    is_stale: age > STALE_AFTER_SECONDS,
  };
}

async function fetchMarkets() {
  if (cache.data && Date.now() - cache.timestamp < CACHE_MS) return cache.data;

  const res = await fetch(`${API}/api/markets`, {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`markets ${res.status}`);

  const rows = await res.json();
  const data = rows.map(mapRow);
  cache.data = data;
  cache.timestamp = Date.now();
  return data;
}

// --- the exported surface, unchanged for callers ---------------------------

export const fetchCryptoData = async () => {
  try {
    return await fetchMarkets();
  } catch (err) {
    // Return NOTHING rather than something made up.
    console.error('[markets] could not load prices:', err.message);
    return [];
  }
};

/**
 * Stocks are not in the lab yet.
 *
 * The original pulled them from Finnhub with a key embedded in the client.
 * That key is one of three that leaked into the public repo, and shipping a
 * replacement to the browser would repeat the mistake. When stocks come
 * back they will come through the same server-side feed as crypto, with the
 * key held on the server.
 */
export const fetchStockData = async () => [];

export const fetchAllMarketData = async () => {
  const [crypto, stocks] = await Promise.all([fetchCryptoData(), fetchStockData()]);
  return [...crypto, ...stocks];
};

/**
 * "Real time" is polling our own API, which is cheap and safe.
 *
 * It used to open a websocket straight to an exchange from the browser.
 * 30s here against 90s at the feed means a price is at most about two
 * minutes old on screen, and every one of those requests stays inside the
 * lab.
 */
export const connectToRealTimeData = (onUpdate) => {
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    cache.timestamp = 0;            // force a real read, not the mount cache
    const data = await fetchCryptoData();
    if (!stopped && data.length) onUpdate(data);
  };

  tick();
  const interval = setInterval(tick, 15_000);
  return () => { stopped = true; clearInterval(interval); };
};

/** Price history for charts, from our own API. */
export const fetchPriceHistory = async (symbol) => {
  try {
    const res = await fetch(`${API}/api/markets/${encodeURIComponent(symbol)}/history`);
    if (!res.ok) return [];
    return (await res.json()).map((p) => ({
      time: p.created_at,
      price: Number(p.price),
    }));
  } catch {
    return [];
  }
};

/**
 * Older name for the same thing - WatchlistPanel imports it.
 *
 * Kept as an alias rather than renamed at the call site: this file already
 * changed behaviour completely, and changing its callers' imports in the
 * same pass would make the diff impossible to review.
 */
export const getMarketData = fetchAllMarketData;

export default {
  getMarketData,
  fetchCryptoData,
  fetchStockData,
  fetchAllMarketData,
  fetchPriceHistory,
  connectToRealTimeData,
  formatPrice,
  formatMarketCap,
};
