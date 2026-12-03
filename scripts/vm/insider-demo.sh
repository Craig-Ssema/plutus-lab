# Demo, beat 5: "mallory" - a LEGITIMATE login from the DMZ that every firewall lets through,
# caught only by the app (R6 cross-user reads).
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P
K=GNS3.kali-01.$P
W=http://10.20.10.10
PW='__SEED_PASSWORD__'
R() { docker exec -e MON_DATA=/var/lib/plutus-mon "$M" python3 /opt/plutus-mon/responder.py "$@"; }
modes() { echo "$1" | docker exec -i "$M" sh -c 'cat > /var/lib/plutus-mon/responder-modes.json'; }
k() { docker exec "$K" sh -c "$1"; }

modes '{"R6":"auto"}'
echo "$(date +%T)  responder: R6 auto for this run"
sleep "${LEAD:-10}"

echo "$(date +%T)  mallory signs in from kali-01 (DMZ) through web-01 - a normal login"
TOK=$(k "curl -s -m 15 -X POST $W/api/auth/login -H 'content-type: application/json' -d '{\"email\":\"mallory@plutus.invalid\",\"password\":\"$PW\"}'" |
      sed -n 's/.*"access":"\([^"]*\)".*/\1/p')
[ -n "$TOK" ] || { echo "  login failed - check the seed password"; modes '{}'; exit 1; }
echo "  signed in. Her own positions: HTTP $(k "curl -s -m 15 -o /dev/null -w %{http_code} -H 'authorization: Bearer $TOK' $W/api/users/mallory/positions")"
sleep 3
for who in alice bob dormant; do
  c=$(k "curl -s -m 15 -o /dev/null -w %{http_code} -H 'authorization: Bearer $TOK' $W/api/users/$who/positions")
  echo "$(date +%T)  mallory reads $who's positions -> HTTP $c"
  sleep 2
done

echo "$(date +%T)  waiting for the responder..."
for i in $(seq 1 60); do
  c=$(k "curl -s -m 10 -w ' %{http_code}' -H 'authorization: Bearer $TOK' $W/api/me")
  case "$c" in *session_revoked*) echo "$(date +%T)  mallory's next request -> $c   (cut off)"; break;; esac
  sleep 1
done
R report | sed -n '/time to contain/,$p' | grep -E 'R6|contained' | tail -2
modes '{}'
echo "$(date +%T)  modes back to defaults"
echo MALLORY-DONE
