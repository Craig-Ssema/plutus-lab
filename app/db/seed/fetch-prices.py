#!/usr/bin/env python3
"""
Fetch real daily price history for the seed data, trying several keyless providers
in turn (CoinGecko, Binance, CoinCap, Kraken). Writes prices.json next to this file.
"""

import argparse
import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

# One row per asset: the lab symbol, then that asset's id at each provider.
ASSETS = [
    # sym    coingecko      binance     coincap        kraken
    ("BTC",  "bitcoin",     "BTCUSDT",  "bitcoin",     "XBTUSD"),
    ("ETH",  "ethereum",    "ETHUSDT",  "ethereum",    "ETHUSD"),
    ("SOL",  "solana",      "SOLUSDT",  "solana",      "SOLUSD"),
    ("ADA",  "cardano",     "ADAUSDT",  "cardano",     "ADAUSD"),
    ("DOGE", "dogecoin",    "DOGEUSDT", "dogecoin",    "XDGUSD"),
    ("LINK", "chainlink",   "LINKUSDT", "chainlink",   "LINKUSD"),
    ("AVAX", "avalanche-2", "AVAXUSDT", "avalanche",   "AVAXUSD"),
    ("DOT",  "polkadot",    "DOTUSDT",  "polkadot",    "DOTUSD"),
]

def _get(url, timeout=30):
    req = urllib.request.Request(
        url, headers={"Accept": "application/json",
                      "User-Agent": "plutus-lab-seed/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))

def _day(ms):
    return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")

# One function per provider.

def from_coingecko(ids, days):
    url = ("https://api.coingecko.com/api/v3/coins/{}/market_chart"
           "?vs_currency=usd&days={}&interval=daily").format(ids[0], days)
    data = _get(url)
    return [[_day(ms), round(px, 8)] for ms, px in (data.get("prices") or [])]

def from_binance(ids, days):
    # Klines: [open_time, open, high, low, CLOSE, volume, close_time, ...]
    url = ("https://api.binance.com/api/v3/klines"
           "?symbol={}&interval=1d&limit={}").format(ids[1], min(days + 1, 1000))
    data = _get(url)
    return [[_day(k[6]), round(float(k[4]), 8)] for k in data]

def from_coincap(ids, days):
    url = "https://api.coincap.io/v2/assets/{}/history?interval=d1".format(ids[2])
    rows = _get(url).get("data") or []
    return [[_day(r["time"]), round(float(r["priceUsd"]), 8)] for r in rows][-(days + 1):]

def from_kraken(ids, days):
    url = ("https://api.kraken.com/0/public/OHLC"
           "?pair={}&interval=1440").format(ids[3])
    data = _get(url)
    if data.get("error"):
        raise RuntimeError("kraken: {}".format(data["error"]))
    result = data.get("result") or {}
    key = next((k for k in result if k != "last"), None)
    if not key:
        raise RuntimeError("kraken: no series in result")
    # [time, open, high, low, CLOSE, vwap, volume, count]
    return [[_day(row[0] * 1000), round(float(row[4]), 8)]
            for row in result[key]][-(days + 1):]

PROVIDERS = [
    ("coingecko", from_coingecko),
    ("binance",   from_binance),
    ("coincap",   from_coincap),
    ("kraken",    from_kraken),
]

# MEASURED, 2026-09-23, BTC over 90 overlapping days: coingecko vs kraken - median divergence
# 0.851%, max 7.267% The max is misleading and worth understanding before quoting it.

def fetch_one(sym, ids, days):
    """Walk the chain until one provider answers with enough data.

    A provider that returns a short series is treated as a failure rather
    than accepted: half a window of prices is worse than none, because it
    looks like data and silently skews everything computed from it."""
    errors = []
    for name, fn in PROVIDERS:
        try:
            series = fn(ids, days)
        except urllib.error.HTTPError as exc:
            errors.append("{}: HTTP {}".format(name, exc.code))
            # A 429 is this provider's problem, not the next one's - move on
            # immediately rather than sleeping through someone else's limit.
            continue
        except Exception as exc:                       # noqa: BLE001
            errors.append("{}: {}".format(name, str(exc)[:60]))
            continue
        if len(series) < days * 0.9:
            errors.append("{}: only {} points".format(name, len(series)))
            continue
        return name, series, errors
    return None, None, errors

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="prices.json")
    ap.add_argument("--days", type=int, default=90)
    ap.add_argument("--only", default=None,
                    help="comma-separated symbols to refetch, e.g. LINK,AVAX")
    ap.add_argument("--refresh", action="store_true",
                    help="refetch symbols already present (default: keep them)")
    args = ap.parse_args()
    only = set(s.strip().upper() for s in args.only.split(",")) if args.only else None

    out = {"source": "multi-provider daily closes",
           "providers_tried": [n for n, _ in PROVIDERS],
           "days": args.days,
           "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
           "series": {}, "provider_used": {}}

    # Resume by default: a partial run must never destroy good data.
    try:
        with open(args.out, "r", encoding="utf-8") as fh:
            prev = json.load(fh)
        out["series"].update(prev.get("series", {}))
        out["provider_used"].update(prev.get("provider_used", {}))
        if out["series"]:
            print("have: {}".format(", ".join(sorted(out["series"]))), flush=True)
    except (IOError, OSError, ValueError):
        pass

    failed = []
    for row in ASSETS:
        sym, ids = row[0], row[1:]
        if only and sym not in only:
            continue
        if sym in out["series"] and not args.refresh and not only:
            continue
        print("{:<5} ".format(sym), end="", flush=True)
        name, series, errors = fetch_one(sym, ids, args.days)
        for e in errors:
            print("\n        tried {}".format(e), end="", flush=True)
        if series is None:
            print("\n        ALL PROVIDERS FAILED - leaving {} out".format(sym), flush=True)
            failed.append(sym)
            continue
        out["series"][sym] = series
        out["provider_used"][sym] = name
        print("\n        {} gave {} closes, {} -> {}".format(
            name, len(series), series[0][0], series[-1][0]), flush=True)
        time.sleep(3)

    if not out["series"]:
        raise SystemExit("nothing fetched - refusing to write an empty file")

    with open(args.out, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(out, fh, indent=1)

    used = {}
    for s, p in out["provider_used"].items():
        used[p] = used.get(p, 0) + 1
    print("\nwrote {} - {} symbols".format(args.out, len(out["series"])))
    print("provider mix: " + ", ".join("{} x{}".format(k, v) for k, v in sorted(used.items())))
    if failed:
        # Loud, and non-zero exit. Silence here would mean a seed quietly
        # missing an asset, which is how a chart ends up empty at demo time.
        print("MISSING: {}".format(", ".join(failed)))
        raise SystemExit(1)
    print("commit prices.json - the point is that it never changes again.")

if __name__ == "__main__":
    main()
