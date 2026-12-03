#!/bin/sh
# Market data feed. Runs on the GNS3 VM and writes into the database, so the app servers
# never need internet access. Crypto from Coinbase (Kraken as fallback), stocks and news
# from Finnhub. If a provider fails, the last real price is kept.

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
DB="GNS3.db-01.$P"

SYMBOLS="BTC ETH SOL LINK DOT AVAX ADA DOGE"

# Coinbase spot: one call per symbol, no key, no rate limit worth worrying
# about at this volume.
coinbase() {
  timeout 8 curl -s "https://api.coinbase.com/v2/prices/$1-USD/spot" 2>/dev/null |
    sed -n 's/.*"amount":"\([0-9.]*\)".*/\1/p'
}

# Kraken ticker: gives last trade AND today's open, so we can derive the
# 24h change that Coinbase does not provide.
kraken_pair() {
  case "$1" in
    BTC)  echo "XBTUSD" ;;
    DOGE) echo "XDGUSD" ;;
    *)    echo "${1}USD" ;;
  esac
}

updated=0
failed=""

for SYM in $SYMBOLS; do
  PRICE=$(coinbase "$SYM")
  SRC="coinbase"

  if [ -z "$PRICE" ]; then
    PAIR=$(kraken_pair "$SYM")
    RESP=$(timeout 8 curl -s "https://api.kraken.com/0/public/Ticker?pair=$PAIR" 2>/dev/null)
    PRICE=$(echo "$RESP" | sed -n 's/.*"c":\["\([0-9.]*\)".*/\1/p' | head -1)
    SRC="kraken"
  fi

  if [ -z "$PRICE" ]; then
    failed="$failed $SYM"
    continue
  fi

  # 24h change.
  OPEN=$(timeout 8 curl -s -A plutus-lab-feed/1.0 \
           "https://api.exchange.coinbase.com/products/$SYM-USD/stats" 2>/dev/null |
         sed -n 's/.*"open":"\([0-9.]*\)".*/\1/p')
  if [ -z "$OPEN" ]; then
    PAIR=$(kraken_pair "$SYM")
    KR=$(timeout 8 curl -s "https://api.kraken.com/0/public/Ticker?pair=$PAIR" 2>/dev/null)
    OPEN=$(echo "$KR" | sed -n 's/.*"o":"\([0-9.]*\)".*/\1/p' | head -1)
  fi
  CHG="NULL"
  if [ -n "$OPEN" ]; then
    CHG=$(awk -v p="$PRICE" -v o="$OPEN" 'BEGIN{ if (o>0) printf "%.4f", ((p-o)/o)*100; else print "NULL" }')
  fi

  docker exec "$DB" psql -U postgres -d plutus -q -c \
    "UPDATE assets
        SET price = $PRICE,
            change_24h_percent = COALESCE($CHG, change_24h_percent),
            updated_at = now()
      WHERE symbol = '$SYM'" >/dev/null 2>&1 && updated=$((updated+1))

  # A price point for the charts, so history keeps growing while the lab runs.
  docker exec "$DB" psql -U postgres -d plutus -q -c \
    "INSERT INTO asset_price_history (asset_id, price, created_at)
     SELECT id, $PRICE, now() FROM assets WHERE symbol = '$SYM'" >/dev/null 2>&1
done

# STOCKS - Finnhub, which needs a key.
KEYFILE=/tmp/finnhub.key
STOCKS="AAPL MSFT NVDA GOOGL AMZN TSLA META JPM"
stock_updated=0

if [ -f "$KEYFILE" ] && [ -s "$KEYFILE" ]; then
  FKEY=$(cat "$KEYFILE")
  for SYM in $STOCKS; do
    Q=$(timeout 8 curl -s "https://finnhub.io/api/v1/quote?symbol=$SYM&token=$FKEY" 2>/dev/null)
    # c = current price, pc = previous close
    CUR=$(echo "$Q" | sed -n 's/.*"c":\([0-9.]*\).*/\1/p')
    PC=$(echo  "$Q" | sed -n 's/.*"pc":\([0-9.]*\).*/\1/p')

    # Finnhub answers 0 for an unknown symbol or an exhausted quota rather than erroring, so a zero
    # price must be treated as no data - writing it would blank the Markets page.
    [ -z "$CUR" ] && continue
    case "$CUR" in 0|0.0|0.00) continue ;; esac

    CHG="NULL"
    if [ -n "$PC" ] && [ "$PC" != "0" ]; then
      CHG=$(awk -v c="$CUR" -v p="$PC" 'BEGIN{ printf "%.4f", ((c-p)/p)*100 }')
    fi

    docker exec "$DB" psql -U postgres -d plutus -q -c \
      "UPDATE assets
          SET price = $CUR,
              change_24h_percent = COALESCE($CHG, change_24h_percent),
              updated_at = now()
        WHERE symbol = '$SYM' AND type = 'stock'" >/dev/null 2>&1 \
      && stock_updated=$((stock_updated+1))

    docker exec "$DB" psql -U postgres -d plutus -q -c \
      "INSERT INTO asset_price_history (asset_id, price, created_at)
       SELECT id, $CUR, now() FROM assets WHERE symbol = '$SYM'" >/dev/null 2>&1
  done
  STOCKNOTE="  stocks $stock_updated/$(echo $STOCKS | wc -w)"
else
  STOCKNOTE="  stocks skipped (no $KEYFILE)"
fi

# Keep the chart candles current: re-fetch only the candles still forming (last 30 min of 5-min,
# last 2 hours, last 2 days).
CANDLES=skipped
if [ -f /tmp/candles-backfill.sh ]; then
  sh /tmp/candles-backfill.sh recent >/dev/null 2>&1 && CANDLES=ok || CANDLES=failed
fi

# MARKET CAPS - once an hour (they move slowly; this stays far inside both free quotas).
CAPSTAMP=/tmp/caps.stamp
CAPNOTE=""
if [ ! -f "$CAPSTAMP" ] || [ -n "$(find "$CAPSTAMP" -mmin +60 2>/dev/null)" ]; then
  capn=0
  IDS="bitcoin,ethereum,solana,chainlink,polkadot,avalanche-2,cardano,dogecoin"
  CG=$(timeout 10 curl -s -A plutus-lab-feed/1.0 \
        "https://api.coingecko.com/api/v3/simple/price?ids=$IDS&vs_currencies=usd&include_market_cap=true" 2>/dev/null)
  SQL=$(printf '%s' "$CG" | python3 -c '
import json, sys
m = {"bitcoin":"BTC","ethereum":"ETH","solana":"SOL","chainlink":"LINK","polkadot":"DOT",
     "avalanche-2":"AVAX","cardano":"ADA","dogecoin":"DOGE"}
try: d = json.load(sys.stdin)
except Exception: d = {}
for k, s in m.items():
    c = (d.get(k) or {}).get("usd_market_cap")
    if isinstance(c, (int, float)) and c > 0:
        print("UPDATE assets SET market_cap_usd = %.2f WHERE symbol = \x27%s\x27 AND type = \x27crypto\x27;" % (c, s))
' 2>/dev/null)
  if [ -n "$SQL" ]; then
    echo "$SQL" | docker exec -i "$DB" psql -U postgres -d plutus -q >/dev/null 2>&1 && capn=$(echo "$SQL" | grep -c UPDATE)
  fi
  if [ -n "$FKEY" ]; then
    for SYM in $STOCKS; do
      MC=$(timeout 8 curl -s "https://finnhub.io/api/v1/stock/profile2?symbol=$SYM&token=$FKEY" 2>/dev/null |
           sed -n 's/.*"marketCapitalization":\([0-9.]*\).*/\1/p')
      [ -z "$MC" ] && continue
      case "$MC" in 0|0.0) continue ;; esac
      docker exec "$DB" psql -U postgres -d plutus -q -c \
        "UPDATE assets SET market_cap_usd = $MC * 1000000 WHERE symbol = '$SYM' AND type = 'stock'" >/dev/null 2>&1 \
        && capn=$((capn+1))
    done
  fi
  # stamp only after a useful run, so a provider outage retries next tick
  [ "$capn" -gt 0 ] && touch "$CAPSTAMP"
  CAPNOTE="  caps $capn/16"
fi

# NEWS - every 20 minutes, Finnhub general + crypto + company news for the eight stocks (last 2
# days).
NEWSSTAMP=/tmp/news.stamp
NEWSNOTE=""
if [ -n "$FKEY" ] && { [ ! -f "$NEWSSTAMP" ] || [ -n "$(find "$NEWSSTAMP" -mmin +20 2>/dev/null)" ]; }; then
  NDIR=$(mktemp -d)
  timeout 10 curl -s "https://finnhub.io/api/v1/news?category=general&token=$FKEY" > "$NDIR/general.json" 2>/dev/null
  timeout 10 curl -s "https://finnhub.io/api/v1/news?category=crypto&token=$FKEY"  > "$NDIR/crypto.json"  2>/dev/null
  NFROM=$(date -u -d '2 days ago' +%F); NTO=$(date -u +%F)
  for SYM in $STOCKS; do
    timeout 10 curl -s "https://finnhub.io/api/v1/company-news?symbol=$SYM&from=$NFROM&to=$NTO&token=$FKEY" > "$NDIR/co-$SYM.json" 2>/dev/null
  done
  NSQL=$(python3 - "$NDIR" <<'PY' 2>/dev/null
import json, os, sys, secrets
d = sys.argv[1]; rows = []
for f in sorted(os.listdir(d)):
    try: items = json.load(open(os.path.join(d, f)))
    except Exception: continue
    if not isinstance(items, list): continue
    cat = 'company' if f.startswith('co-') else f.split('.')[0]
    for a in items[:120]:
        if not isinstance(a, dict) or not a.get('headline') or not a.get('url') or not a.get('datetime'): continue
        rel = [s.strip().upper() for s in str(a.get('related') or '').split(',') if s.strip()]
        if f.startswith('co-'): rel = sorted(set(rel + [f[3:-5]]))
        rows.append({'provider_id': str(a.get('id') or a['url'])[:200], 'headline': str(a['headline'])[:400],
                     'summary': str(a.get('summary') or '')[:1200], 'source': str(a.get('source') or '')[:80],
                     'url': str(a['url'])[:1000], 'image_url': str(a.get('image') or '')[:1000] or None,
                     'category': cat, 'related': rel[:10], 'published_at': int(a['datetime'])})
if rows:
    data = json.dumps(rows)
    tag = 'n' + secrets.token_hex(6)
    while tag in data: tag = 'n' + secrets.token_hex(6)
    print("INSERT INTO news_articles (provider_id, headline, summary, source, url, image_url, category, related, published_at) "
          "SELECT r.provider_id, r.headline, r.summary, r.source, r.url, r.image_url, r.category, r.related, to_timestamp(r.published_at) "
          "FROM json_populate_recordset(NULL::record_news, $%s$%s$%s$::json) r "
          "ON CONFLICT (provider, provider_id) DO NOTHING;" % (tag, data, tag))
PY
)
  rm -rf "$NDIR"
  if [ -n "$NSQL" ]; then
    NADD=$( { echo "CREATE TEMP TABLE record_news (provider_id text, headline text, summary text, source text, url text, image_url text, category text, related text[], published_at bigint);"; printf '%s\n' "$NSQL"; } |
            docker exec -i "$DB" psql -U postgres -d plutus 2>/dev/null | grep -o 'INSERT 0 [0-9]*' | awk '{print $3}')
    # keep 14 days
    docker exec "$DB" psql -U postgres -d plutus -q -c "DELETE FROM news_articles WHERE published_at < now() - interval '14 days'" >/dev/null 2>&1
    touch "$NEWSSTAMP"
    NEWSNOTE="  news +${NADD:-0}"
  fi
fi

echo "[feeder] $(date -u +%H:%M:%S) crypto $updated/$(echo $SYMBOLS | wc -w)${failed:+ FAILED:$failed}$STOCKNOTE  candles $CANDLES$CAPNOTE$NEWSNOTE"
