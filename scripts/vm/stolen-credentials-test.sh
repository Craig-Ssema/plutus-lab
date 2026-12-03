# Stolen-credentials test: sign in as bob from kali-01 with his real password.
# Expect an R9 incident waiting for approval; after approval the session, API key and
# password must all stop working. Run through scripts\run-stolen-credentials-test.ps1.

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P; K=GNS3.kali-01.$P; D=GNS3.db-01.$P
W=http://10.20.10.10
V=bob
PW='__SEED_PASSWORD__'
k() { docker exec "$K" sh -c "$1"; }
sql() { docker exec "$D" psql -U postgres -d plutus -tAc "$1"; }
code() { k "curl -s -m 15 -o /dev/null -w %{http_code} $1"; }
login() { k "curl -s -m 15 -w ' HTTP%{http_code}' -X POST $W/api/auth/login -H 'content-type: application/json' -d '{\"email\":\"$V@plutus.invalid\",\"password\":\"$PW\"}'"; }
T0=$(date +%s)
echo "$(date -u +%T)  START (UTC)  victim $V; $V's known addresses (30 d): $(sql "select string_agg(distinct host(ip),',') from login_history where user_id=(select id from users where email='$V@plutus.invalid') and succeeded and created_at>now()-interval '30 days'")"
TOK=$(login | sed -n 's/.*"access":"\([^"]*\)".*/\1/p'); [ -n "$TOK" ] || { echo "login failed"; exit 1; }
H="-H 'authorization: Bearer $TOK'"
echo "$(date -u +%T)  1. signed in as $V from kali-01 (valid password)"
for p in /api/me /api/me/portfolio /api/me/orders /api/me/logins /api/dm; do
  echo "$(date -u +%T)  2. GET $p -> HTTP $(code "$H $W$p")"; sleep 1
done
KEY=$(k "curl -s -m 15 -X POST $W/api/me/keys $H -H 'content-type: application/json' -d '{\"name\":\"sync\",\"scopes\":[\"portfolio:read\",\"orders:read\"]}'" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
echo "$(date -u +%T)  3. created an API key: ${KEY%%.*}.****  (/v1/portfolio -> HTTP $(code "-H 'authorization: Bearer $KEY' $W/v1/portfolio"))"
sleep 5
echo ""
echo "=== incidents since start (mon-01) ==="
docker exec "$M" python3 -c "
import json
for l in open('/var/lib/plutus-mon/incidents.jsonl'):
    i=json.loads(l)
    if i['first']>=$T0: print('  ',i['rule'],i['severity'],i['title'], ' +%.2fs' % (i['first']-$T0))"
echo "=== audit trail since start ==="
sql "select '   '||to_char(occurred_at,'HH24:MI:SS')||'  '||kind||'  '||coalesce(host(actor_ip),'')||'  '||coalesce(subject,'') from app_audit_events where occurred_at>=to_timestamp($T0) order by occurred_at"
echo "=== responder ==="
docker exec -e MON_DATA=/var/lib/plutus-mon "$M" python3 /opt/plutus-mon/responder.py pending
echo ""
echo "$(date -u +%T)  >>> NOW: approve the R9 incident in the SOC console (waiting up to 5 min) <<<"
for i in $(seq 1 150); do
  [ "$(sql "select password_reset_required from users where email='$V@plutus.invalid'")" = "t" ] && break
  sleep 2
done
echo "$(date -u +%T)  lock seen: password_reset_required = $(sql "select password_reset_required from users where email='$V@plutus.invalid'")"
sleep 1
echo "$(date -u +%T)  4. attacker after containment:"
echo "     old session  /api/me        -> HTTP $(code "$H $W/api/me")"
echo "     API key      /v1/portfolio  -> HTTP $(code "-H 'authorization: Bearer $KEY' $W/v1/portfolio")"
echo "     sign in again              -> $(login)"
echo "=== responder record ==="
docker exec "$M" python3 -c "
import json
for l in open('/var/lib/plutus-mon/responder.jsonl'):
    r=json.loads(l)
    if float(r.get('t_saw') or 0)>=$T0 and r.get('rule')=='R9':
        print('  ',r.get('mode'),'|',r.get('outcome'))
        if r.get('t_approved'): print('   detect->approve %.1fs, action %.2fs, verified %s' % (r['t_approved']-r.get('t_first_event',r['t_saw']), r.get('action_s',0), r.get('verified')))"
echo ""
echo "NEXT: scripts\\reset-password.ps1 -Email $V@plutus.invalid -UseSeed   (gives bob back the seed password)"
echo STOLEN-CREDS-RUN2-DONE