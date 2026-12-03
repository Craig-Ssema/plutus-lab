#!/bin/sh
# Pulls finished OHLCV candles from public exchange APIs into asset_candles.
# Runs on the GNS3 VM. Every row is an upsert, so it's safe to re-run.
#   sh candles-backfill.sh full     (after starting the lab)
#   sh candles-backfill.sh recent   (only the candles still forming)

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
DB="GNS3.db-01.$P"
MODE="${1:-full}"             # full | recent
OUT=/tmp/candles-$MODE.sql

python3 - "$OUT" "$MODE" <<'PY'
import json, sys, time, urllib.request, datetime as dt

out = open(sys.argv[1], "w")
MODE = sys.argv[2] if sys.argv[2] in ("full", "recent") else "full"
UA = {"User-Agent": "plutus-lab-feed/1.0"}
CRYPTO = ["BTC", "ETH", "SOL", "LINK", "DOT", "AVAX", "ADA", "DOGE"]
STOCKS = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "TSLA", "META", "JPM"]
KRAKEN = {"BTC": "XBTUSD", "DOGE": "XDGUSD"}

def get(url, timeout=15):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")

def num(x):
    v = float(x)
    if v != v or v in (float("inf"), float("-inf")):
        raise ValueError("bad number")
    return repr(v)

rows = 0
def emit(sym, res, ts, o, h, l, c, v, src):
    global rows
    o, h, l, c = float(o), float(h), float(l), float(c)
    if min(o, h, l, c) <= 0 or h < max(o, c, l) or l > min(o, c):
        return
    vol = "NULL" if v is None else num(v)
    out.write(
        "INSERT INTO asset_candles (asset_id,resolution,bucket,open,high,low,close,volume,source) "
        "SELECT id,'%s',to_timestamp(%d),%s,%s,%s,%s,%s,'%s' FROM assets WHERE symbol='%s' "
        "ON CONFLICT (asset_id,resolution,bucket) DO UPDATE SET open=EXCLUDED.open,high=EXCLUDED.high,"
        "low=EXCLUDED.low,close=EXCLUDED.close,volume=EXCLUDED.volume,source=EXCLUDED.source,fetched_at=now();\n"
        % (res, int(ts), num(o), num(h), num(l), num(c), vol, src, sym))
    rows += 1

RES = {300: "5min", 3600: "hour", 86400: "day"}

def coinbase(sym, gran, count):
    # Coinbase returns at most 300 candles per call; page backwards.
    n = 0
    end = int(time.time())
    iso = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    while n < count:
        span = min(300, count - n)
        start = end - gran * span
        url = ("https://api.exchange.coinbase.com/products/%s-USD/candles?granularity=%d&start=%s&end=%s"
               % (sym, gran, iso(start), iso(end)))
        data = json.loads(get(url))
        if not isinstance(data, list) or not data:
            break
        for t, lo, hi, op, cl, vol in data:   # coinbase order: time low high open close volume
            emit(sym, RES[gran], t, op, hi, lo, cl, vol, "coinbase")
            n += 1
        end = start
        time.sleep(0.15)
    return n

def kraken(sym, gran, count):
    pair = KRAKEN.get(sym, sym + "USD")
    data = json.loads(get("https://api.kraken.com/0/public/OHLC?pair=%s&interval=%d" % (pair, gran // 60)))
    if data.get("error"):
        return 0
    series = [v for k, v in data["result"].items() if k != "last"][0][-count:]
    for t, op, hi, lo, cl, vwap, vol, cnt in series:
        emit(sym, RES[gran], t, op, hi, lo, cl, vol, "kraken")
    return len(series)

# full   : what LAB UP runs - 25h of 5-min, 12.5 days hourly, ~5 years daily
# recent : what the price feed runs every 90s - just the candles still forming
PLAN = {"full":   ((300, 300), (3600, 300), (86400, 1800)),
        "recent": ((300, 6),   (3600, 2),   (86400, 2))}[MODE]

report = []
for sym in CRYPTO:
    got = []
    for gran, count in PLAN:
        try:
            n = coinbase(sym, gran, count); src = "coinbase"
        except Exception:
            n = 0
        if n == 0:
            try:
                n = kraken(sym, gran, count); src = "kraken"
            except Exception:
                n = 0; src = "none"
        got.append("%s %d %s" % (RES[gran], n, src))
    report.append("  %-5s %s" % (sym, "  ".join(got)))

# Stocks: Yahoo's public chart endpoint (no key).
def yahoo(sym, rng, interval, res, step):
    ua = {"User-Agent": "Mozilla/5.0 (plutus-lab)"}
    url = ("https://query1.finance.yahoo.com/v8/finance/chart/%s?range=%s&interval=%s"
           % (sym, rng, interval))
    req = urllib.request.Request(url, headers=ua)
    with urllib.request.urlopen(req, timeout=15) as r:
        d = json.loads(r.read().decode("utf-8", "replace"))
    res0 = d["chart"]["result"][0]
    ts = res0.get("timestamp") or []
    q = res0["indicators"]["quote"][0]
    n = 0
    for i, t in enumerate(ts):
        o, h, l, c, v = (q["open"][i], q["high"][i], q["low"][i], q["close"][i], q["volume"][i])
        if None in (o, h, l, c):
            continue
        emit(sym, res, t - (t % step), o, h, l, c, v, "yahoo")
        n += 1
    return n

# Stocks only in full mode: the unofficial endpoint is not something to hit every 90 seconds.
for sym in (STOCKS if MODE == "full" else []):
    try:
        n5 = yahoo(sym, "5d", "5m", "5min", 300)
        nh = yahoo(sym, "1mo", "60m", "hour", 3600)
        nd = yahoo(sym, "5y", "1d", "day", 86400)
        report.append("  %-5s 5min %d  hour %d  day %d  yahoo" % (sym, n5, nh, nd))
    except Exception as e:
        report.append("  %-5s 0  (yahoo: %s)" % (sym, type(e).__name__))
    time.sleep(0.5)

out.close()
if MODE == "full":
    print("\n".join(report))
    print("  rows to upsert: %d" % rows)
PY

docker exec -i "$DB" psql -U postgres -d plutus -q -v ON_ERROR_STOP=0 < "$OUT" 2>&1 | grep -v '^INSERT' | head -5
if [ "$MODE" = "recent" ]; then rm -f "$OUT"; exit 0; fi
echo "=== in db-01 ==="
docker exec "$DB" psql -U postgres -d plutus -tAc "
select '  '||rpad(a.symbol,6)||rpad(c.resolution,5)||count(*)||' candles, '||
       to_char(min(c.bucket),'YYYY-MM-DD')||' .. '||to_char(max(c.bucket),'YYYY-MM-DD HH24:MI')
  from asset_candles c join assets a on a.id=c.asset_id
 group by a.symbol,c.resolution order by a.symbol,c.resolution"
rm -f "$OUT"
