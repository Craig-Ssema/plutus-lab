# Final health check for LAB UP. Prints one line per check and a last line
# of exactly "HEALTH OK" or "HEALTH FAIL" for start-lab.ps1 to read.
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
bad=0
for n in web-01 api-01 db-01; do
  s=$(docker inspect -f '{{.State.Running}}' "GNS3.$n.$P" 2>/dev/null)
  if [ "$s" = "true" ]; then echo "  ok    $n container running"; else echo "  FAIL  $n container not running"; bad=1; fi
done
if docker exec "GNS3.api-01.$P" sh -c 'ping -c 1 -W 3 10.20.20.1 >/dev/null 2>&1'; then
  echo "  ok    network: api-01 reaches its router"
else echo "  FAIL  network: api-01 cannot reach its router (switch or router not up)"; bad=1; fi
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://10.20.10.10/api/health)
if [ "$code" = "200" ]; then echo "  ok    site: web-01 -> api-01 -> db-01 answers (/api/health 200)"
else echo "  FAIL  site: /api/health answered ${code:-nothing}"; bad=1; fi
[ $bad -eq 0 ] && echo "HEALTH OK" || echo "HEALTH FAIL"
