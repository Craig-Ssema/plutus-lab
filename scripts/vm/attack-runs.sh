# Measured attack runs, each checked from the attacker's side as well:
#   1. kali-01 connects straight to db-01:5432     -> R3 -> router block list
#   2. kali-01 port-scans api-01                   -> R2 -> router block list
#   3. credential stuffing through web-01           -> R4 -> app sign-in block
#   4. wash trading between two accounts in a duel  -> R7 -> approval, entries suspended

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P
K=GNS3.kali-01.$P
DB=GNS3.db-01.$P
W=http://10.20.10.10
KALI=10.20.10.66
R() { docker exec -e MON_DATA=/var/lib/plutus-mon "$M" python3 /opt/plutus-mon/responder.py "$@"; }
now() { python3 -c 'import time; print("%.3f" % time.time())'; }
dt() { python3 -c "print('%.2f' % ($2 - $1))"; }
modes() { echo "$1" | docker exec -i "$M" sh -c 'cat > /var/lib/plutus-mon/responder-modes.json'; }
reach() { docker exec "$K" sh -c 'ping -c 1 -W 1 10.20.10.1 >/dev/null 2>&1 && echo reaches || echo BLOCKED'; }
wait_blocked() {   # attacker side: poll every 0.5 s (max 60 s) until kali-01 is cut off
  for i in $(seq 1 120); do [ "$(reach)" = BLOCKED ] && { now; return; }; sleep 0.5; done; echo none
}
lift() { R unblock $KALI >/dev/null 2>&1; for i in $(seq 1 20); do [ "$(reach)" = reaches ] && break; sleep 1; done; echo "  kali-01 unblocked: $(reach)"; }
last() { R report | sed -n '/time to contain/,$p' | tail -4; }

echo "=== 0. baseline: kali-01 -> R1 gateway: $(reach)   BLOCKLIST: $(R blocks | sed -n 's/.*on R1 now: //p')"

echo; echo "=== RUN 1: kali-01 -> db-01:5432 (R3, auto) ==="
modes '{"R1":"auto","R2":"auto","R3":"auto"}'
T0=$(now)
docker exec "$K" sh -c 'nmap -Pn -sT -n -p 5432 --max-retries 0 10.20.30.30 >/dev/null 2>&1'
TV=$(wait_blocked)
[ "$TV" = none ] && echo "  NOT contained within 60 s" || echo "  attacker cut off $(dt $T0 $TV) s after the first packet (attacker-side check)"
last; lift

echo; echo "=== RUN 2: kali-01 port-scans api-01 (R2, auto) ==="
sleep 5
T0=$(now)
docker exec "$K" sh -c 'nmap -Pn -sS -n -p 1-200,3000 --max-retries 1 -T4 10.20.20.20 >/dev/null 2>&1' &
TV=$(wait_blocked); wait
[ "$TV" = none ] && echo "  NOT contained within 60 s" || echo "  attacker cut off $(dt $T0 $TV) s after the scan started (attacker-side check)"
last; lift
modes '{}'

echo; echo "=== RUN 3: credential stuffing from kali-01 through web-01 (R4, auto) ==="
modes '{"R4":"auto"}'
# Unrelated older evidence from the same address (a user's typos 90 s earlier): the incident's
# MTTC must start at the stuffing burst, not at these (see episode() in the correlator).
docker exec "$K" sh -c 'for u in typo-a typo-b; do curl -s -o /dev/null -X POST http://10.20.10.10/api/auth/login \
  -H "Content-Type: application/json" -d "{\"email\":\"$u-$(date +%s)@example.test\",\"password\":\"oops-typo-1\"}"; done'
echo "  (2 unrelated failed logins from kali-01, then 90 s quiet)"; sleep 90
T0=$(now)
docker exec "$K" sh -c 'for i in 1 2 3 4 5 6; do curl -s -o /dev/null -X POST http://10.20.10.10/api/auth/login \
  -H "Content-Type: application/json" -d "{\"email\":\"stuffed-$i-$(date +%s)@example.test\",\"password\":\"Summer2026!\"}"; done'
TV=none
for i in $(seq 1 40); do
  C=$(docker exec "$K" sh -c 'curl -s -o /dev/null -w %{http_code} -X POST http://10.20.10.10/api/auth/login -H "Content-Type: application/json" -d "{\"email\":\"probe@example.test\",\"password\":\"x-probe-123456\"}"')
  [ "$C" = 429 ] && { TV=$(now); break; }; sleep 0.5
done
[ "$TV" = none ] && echo "  NOT contained" || echo "  kali-01 logins refused (HTTP 429) $(dt $T0 $TV) s after the first stuffing attempt (attacker-side check; at most 9 failures, the app's own block is at 10)"
docker exec "$M" sh -c 'curl -s -m 5 http://127.0.0.1:8080/api/incidents' | python3 -c "
import json, sys
i = next((i for i in json.load(sys.stdin) if i['rule'] == 'R4' and i['first'] >= $T0 - 5), None)
print('  incident evidence: episode starts %.1f s before the incident, oldest event in the window %.1f s before' % (
      i['first'] - i['t_first_event'], i['first'] - i.get('t_window_first', i['t_first_event'])) if i else '  (no new R4 incident)')"
last
modes '{}'

echo; echo "=== RUN 4: wash trading in a duel (R7, approve) -> approved in the console ==="
T=$(date +%s); PW="$(head -c 18 /dev/urandom | base64 | tr -d '=+/')Aa1!"
reg() { curl -s -m 15 -X POST "$W/api/auth/register" -H 'content-type: application/json' \
          -d "{\"email\":\"$1@example.test\",\"password\":\"$PW\",\"username\":\"$1\"}" | sed -n 's/.*"access":"\([^"]*\)".*/\1/p'; }
order() { curl -s -m 15 -o /tmp/ar-o.json -w '%{http_code}' -X POST "$W/api/competitions/$CID/orders" \
            -H "authorization: Bearer $1" -H 'content-type: application/json' -d "{\"symbol\":\"BTC\",\"side\":\"$2\",\"quantity\":$3}"; }
UA=washa$T; UB=washb$T; ADM=atkadm$T
A=$(reg $UA); B=$(reg $UB); AD=$(reg $ADM)
docker exec "$DB" psql -U postgres -d plutus -qc "update users set is_admin=true where email='$ADM@example.test'"
CID=$(curl -s -m 15 -X POST "$W/api/duels" -H "authorization: Bearer $A" -H 'content-type: application/json' \
        -d "{\"hours\":1,\"opponent\":\"$UB\"}" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
curl -s -m 15 -o /dev/null -X POST "$W/api/competitions/$CID/join" -H "authorization: Bearer $B" -H 'content-type: application/json' -d '{}'
echo "  duel $CID between $UA and $UB; B buys, waits out the mirror window"
order "$B" BUY 0.005 >/dev/null; sleep 12
T0=$(now)
for i in 1 2 3; do order "$A" BUY 0.001 >/dev/null; sleep 1; order "$B" SELL 0.001 >/dev/null; sleep 2; done
INC=""
for i in $(seq 1 30); do
  curl -s -m 15 -o /tmp/ar.json -H "authorization: Bearer $AD" $W/api/admin/responder
  INC=$(python3 -c "import json; d=json.load(open('/tmp/ar.json')); print(next((p['incident'] for p in d['pending'] if p['rule']=='R7' and 'wash' in (p.get('title') or '')), ''))")
  [ -n "$INC" ] && break; sleep 1
done
if [ -z "$INC" ]; then echo "  no R7 wash decision waiting"; else
  TW=$(now); echo "  R7 waiting in the console $(dt $T0 $TW) s after the first mirrored trade"
  sleep 20      # a person reading the incident before deciding
  C=$(curl -s -m 40 -o /tmp/ar.json -w '%{http_code}' -X POST $W/api/admin/responder/command -H "authorization: Bearer $AD" \
        -H 'content-type: application/json' -d "{\"op\":\"approve\",\"incident\":\"$INC\",\"reason\":\"attack run 4: confirmed wash pattern\"}")
  echo "  approve -> HTTP $C $(python3 -c "import json; print(json.load(open('/tmp/ar.json')).get('outcome'))")"
  CA=$(order "$A" BUY 0.001); CB=$(order "$B" BUY 0.001); TV=$(now)
  echo "  attacker side: next orders A -> HTTP $CA, B -> HTTP $CB   ($(dt $T0 $TV) s after the first mirrored trade)"
  docker exec "$DB" psql -U postgres -d plutus -tAc "select '  entry of '||p.username||': suspended='||(e.suspended_at is not null) from competition_entries e join profiles p on p.id=e.user_id where e.competition_id='$CID'"
fi
unset A B AD PW
last
modes '{}'
echo; echo "=== after: modes $(R blocks | sed -n 's/.*modes: //p')"
echo "=== BLOCKLIST: $(R blocks | sed -n 's/.*on R1 now: //p')"
echo ATTACK-RUNS-DONE
