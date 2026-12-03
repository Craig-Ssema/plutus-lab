# Does the Finnhub key on the VM work? Never prints the key.
[ -s /tmp/finnhub.key ] || { echo "  NO KEY on the VM"; exit 1; }
K=$(cat /tmp/finnhub.key)
code=$(curl -s -m 10 -o /tmp/fh.json -w '%{http_code}' -H "X-Finnhub-Token: $K" 'https://finnhub.io/api/v1/quote?symbol=AAPL')
unset K
echo "  HTTP $code  AAPL quote: $(python3 -c 'import json;d=json.load(open("/tmp/fh.json"));print("price", d.get("c"))' 2>/dev/null || head -c 80 /tmp/fh.json)"
rm -f /tmp/fh.json
echo FINNHUB-CHECK-DONE
