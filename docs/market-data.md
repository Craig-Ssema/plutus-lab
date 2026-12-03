# Market data

All prices are real. The app never makes up a price: if every provider fails, the last real price is kept and
marked stale, and an order on a stale price is rejected.

## Where prices come from

| What | Source | Runs on |
|---|---|---|
| Live crypto prices | CoinGecko, then Kraken (keyless) | the API itself, every 90 s (`app/api/src/lib/prices.js`) |
| Live crypto in the lab | Coinbase, then Kraken | price feed on the GNS3 VM (`scripts/vm/price-feeder.sh`) |
| Stock prices and news | Finnhub (needs a free key) | price feed on the GNS3 VM |
| Chart candles (OHLCV) | public exchange APIs | `scripts/vm/candles-backfill.sh` |
| Seed history (90 days) | CoinGecko, Binance, CoinCap, Kraken in turn | `app/db/seed/fetch-prices.py`, frozen in `prices.json` |

In the lab the app servers have no internet access, so the feed runs on the GNS3 VM and writes into the
database. The browser only ever talks to our own API.

## Why a chain of providers

On the first fetch of eight coins, CoinGecko rate-limited after five, Binance was geo-blocked (HTTP 451) and
CoinCap didn't resolve. Kraken answered for the other three. With a single provider, three of the eight coins
would have had no price.

## Why keyless, and no fallback values

Crypto prices need no key at all, and a tool without a key can't leak one. The Finnhub key is read from the
environment on the VM and never goes into the web bundle or the repo. A missing secret stops the service at
startup instead of falling back to a default.

## Providers disagree about when a day ends

CoinGecko's daily series is a rolling window anchored to the time of the request, so the same request on two
days gives different numbers. That's why the seed prices are frozen in `prices.json`, and why every competition
fill records `price_source` and `price_asof`.
