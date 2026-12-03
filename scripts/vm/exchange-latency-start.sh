# Start (or keep) the exchange-latency probe on the GNS3 VM.
PF=/tmp/exchange-latency.pid
if [ -s "$PF" ] && kill -0 "$(cat "$PF")" 2>/dev/null && grep -q 'exchange-latency' "/proc/$(cat "$PF")/cmdline" 2>/dev/null; then
  echo "  latency probe already running (pid $(cat "$PF"))"
else
  nohup python3 /tmp/exchange-latency.py >> /tmp/exchange-latency.log 2>&1 &
  echo $! > "$PF"
  sleep 3
  if kill -0 "$(cat "$PF")" 2>/dev/null; then echo "  latency probe started (pid $(cat "$PF"))"
  else echo "  latency probe FAILED to start:"; tail -5 /tmp/exchange-latency.log; fi
fi
# Finnhub is probed WITHOUT the key on purpose (the probe only times the round trip), so its 401
# is expected and says nothing about the key.
python3 /tmp/exchange-latency.py once | python3 -c 'import json,sys; d=json.load(sys.stdin); [print("   %-18s %s ms  (HTTP %s%s)" % (t["name"], t["ms"], t["status"], ", expected: no key sent" if t["name"]=="Finnhub" and str(t["status"])=="401" else "")) for t in d["targets"]]'
