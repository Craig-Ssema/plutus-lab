# False-positive test: automatic responses on, while only normal users use the site.
# Any incident or action during the run counts as a false alarm. Resets everything afterwards.

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P
K=GNS3.kali-01.$P
DUR=${DUR:-600}
TAG=$(date +%H%M)
R() { docker exec -e MON_DATA=/var/lib/plutus-mon "$M" python3 /opt/plutus-mon/responder.py "$@"; }
T0=$(date +%s)
N0=$(docker exec "$M" sh -c 'wc -l < /var/lib/plutus-mon/responder.jsonl')
echo '{"R1":"auto","R2":"auto","R3":"auto","R4":"auto","R5":"auto","R6":"auto"}' |
  docker exec -i "$M" sh -c 'cat > /var/lib/plutus-mon/responder-modes.json'
echo "=== normal traffic test: $DUR s, responder AUTO R1-R6 (R7 approve), start $(date -u +%H:%M:%SZ) ==="

# DMZ users (kali-01 has no python: plain sh + curl)
cat > /tmp/dmz-user.sh <<'EOF'
W=http://10.20.10.10; N=$1$3; END=$(( $(date +%s) + $2 )); PW="Dmz-$N-$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n')"
E="benigndmz$N@example.test"; REQ=0; BAD=0
tok() { sed -n 's/.*"access":"\([^"]*\)".*/\1/p'; }
T=$(curl -s -m 15 -X POST $W/api/auth/register -H 'content-type: application/json' -d "{\"email\":\"$E\",\"password\":\"$PW\",\"username\":\"benigndmz$N\"}" | tok)
[ -n "$T" ] || { echo "  benigndmz$N SIGNUP FAILED - stopping (a run on an old account would only produce failed logins)"; exit 1; }
while [ "$(date +%s)" -lt "$END" ]; do
  for p in markets tape competitions feed me me/positions charts/ETH status; do
    c=$(curl -s -m 15 -o /dev/null -w %{http_code} -H "authorization: Bearer $T" $W/api/$p); REQ=$((REQ+1))
    [ "$c" -ge 200 ] && [ "$c" -lt 300 ] || BAD=$((BAD+1))
    sleep $(( $(od -An -N1 -tu1 /dev/urandom) % 3 + 1 ))
  done
  if [ $(( $(od -An -N1 -tu1 /dev/urandom) % 4 )) -eq 0 ]; then      # sign out, back in, sometimes with a typo
    curl -s -m 15 -o /dev/null -X POST $W/api/auth/logout -H "authorization: Bearer $T"
    sleep 8
    if [ $(( $(od -An -N1 -tu1 /dev/urandom) % 3 )) -eq 0 ]; then
      curl -s -m 15 -o /dev/null -X POST $W/api/auth/login -H 'content-type: application/json' -d "{\"email\":\"$E\",\"password\":\"${PW}x\"}"; sleep 3
    fi
    T=$(curl -s -m 15 -X POST $W/api/auth/login -H 'content-type: application/json' -d "{\"email\":\"$E\",\"password\":\"$PW\"}" | tok); REQ=$((REQ+2))
  fi
  sleep $(( $(od -An -N1 -tu1 /dev/urandom) % 10 + 5 ))
done
echo "  benigndmz$N (kali-01, DMZ)   requests $REQ  non-2xx $BAD  last token $( [ -n "$T" ] && echo ok || echo MISSING)"
EOF
docker cp /tmp/dmz-user.sh "$K:/tmp/dmz-user.sh"
docker exec "$K" sh /tmp/dmz-user.sh 1 "$DUR" "$TAG" > /tmp/dmz1.out 2>&1 &
docker exec "$K" sh /tmp/dmz-user.sh 2 "$DUR" "$TAG" > /tmp/dmz2.out 2>&1 &
python3 /tmp/normal_users.py 6 "$DUR" "$TAG"
wait
cat /tmp/dmz1.out /tmp/dmz2.out
sleep 20                                   # let the last events reach mon-01

echo '{}' | docker exec -i "$M" sh -c 'cat > /var/lib/plutus-mon/responder-modes.json'
echo "=== modes back to defaults (dry-run, R7 approve) ==="

echo "=== what the detection side did during the run ==="
docker exec "$M" sh -c 'curl -s -m 5 http://127.0.0.1:8080/api/incidents' | python3 -c "
import json, sys
incs = [i for i in json.load(sys.stdin) if i['first'] >= $T0]
print('  incidents opened: %d' % len(incs))
for i in incs:
    print('    %s %-8s x%d  %s' % (i['rule'], i['severity'], i['count'], i['title'][:100]))"
docker exec "$M" sh -c "tail -n +$((N0+1)) /var/lib/plutus-mon/responder.jsonl" | python3 -c "
import json, sys
recs = [json.loads(l) for l in sys.stdin if l.strip()]
recs = [r for r in recs if r.get('rule') not in ('reconcile', 'console') and 'command_id' not in r]
acted = [r for r in recs if r.get('t_confirmed') or str(r.get('outcome','')).startswith(('BLOCKED', 'BLOCK_LOGIN', 'HARDEN', 'REVOKE', 'SUSPEND', 'APP ACTION', 'BLOCK FAILED'))]
print('  responder decisions: %d   actions carried out against benign users: %d' % (len(recs), len(acted)))
for r in recs:
    print('    %s %-16s %-28s %s' % (r['rule'], r.get('action',''), str(r.get('target'))[:28], r['outcome'][:90]))
print('  FALSE-ALARM ACTIONS: %d' % len(acted))"
echo "=== R1 BLOCKLIST after the run ==="
R blocks | sed 's/^/  /'
for ip in $(R blocks | sed -n 's/.*on R1 now: //p' | tr ',' ' '); do
  case "$ip" in *none*) ;; *) echo "  lifting $ip"; R unblock "$ip" ;; esac
done
echo BENIGN-RUN-DONE
