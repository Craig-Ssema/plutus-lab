# Runs the price feed in a loop in the background (every 30 seconds).

PIDFILE=/tmp/price-feeder.pid

if [ -f "$PIDFILE" ] && kill -0 "$(cat $PIDFILE)" 2>/dev/null; then
  echo "feeder already running (pid $(cat $PIDFILE))"
  tail -3 /tmp/price-feeder.log 2>/dev/null | sed 's/^/  /'
  exit 0
fi

cat > /tmp/price-loop.sh <<'LOOP'
#!/bin/sh
while true; do
  sh /tmp/price-feeder.sh >> /tmp/price-feeder.log 2>&1
  # keep the log from growing without bound over a long lab session
  tail -200 /tmp/price-feeder.log > /tmp/price-feeder.log.tmp 2>/dev/null &&
    mv /tmp/price-feeder.log.tmp /tmp/price-feeder.log
  # 30 s (was 90): the price on screen lagged CoinMarketCap/Yahoo by up to two minutes.
  sleep 30
done
LOOP

nohup sh /tmp/price-loop.sh >/dev/null 2>&1 &
echo $! > "$PIDFILE"
echo "feeder started (pid $(cat $PIDFILE)), refreshing every 30s"
sleep 12
echo "first run:"
tail -2 /tmp/price-feeder.log 2>/dev/null | sed 's/^/  /'
