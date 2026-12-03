set -u
# Deploy the correlator into mon-01 and (re)start it.
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P
docker inspect -f '{{.State.Running}}' "$M" 2>/dev/null | grep -q true || { echo "MON-01 NOT RUNNING"; exit 1; }
[ -s /tmp/mon/correlator.py ] || { echo "NOTHING STAGED in /tmp/mon"; exit 1; }

echo "=== copying into mon-01 ==="
docker exec "$M" mkdir -p /opt/plutus-mon /var/lib/plutus-mon /etc/suricata/rules
docker cp /tmp/mon/correlator.py "$M:/opt/plutus-mon/correlator.py"
docker cp /tmp/mon/plutus.rules  "$M:/etc/suricata/rules/plutus.rules"
docker exec "$M" python3 -m py_compile /opt/plutus-mon/correlator.py && echo "  correlator.py compiles"
# responder.py BEFORE the correlator starts: the correlator imports it once (console view, command
# queue) and keeps that copy.
[ -s /tmp/mon/responder.py ] && docker cp /tmp/mon/responder.py "$M:/opt/plutus-mon/responder.py"

echo "=== (re)starting the correlator ==="
# Stop and start are SEPARATE execs: a shell whose own text contains
# "python3 .../correlator.py" would be matched (and killed) by pkill -f.
docker exec "$M" pkill -f '[p]ython3 /opt/plutus-mon/correlator.py' 2>/dev/null; sleep 1
# -d: detached, so the correlator is not tied to this exec session.
docker exec -d -e MON_DATA=/var/lib/plutus-mon "$M" \
  sh -c 'exec python3 /opt/plutus-mon/correlator.py >> /var/lib/plutus-mon/correlator.log 2>&1'
sleep 3
docker exec "$M" sh -c 'tail -4 /var/lib/plutus-mon/correlator.log' | sed 's/^/  /'

echo "=== responder (dry-run by default, changes nothing) ==="
if [ -s /tmp/mon/responder.py ]; then
  docker cp /tmp/mon/responder.py "$M:/opt/plutus-mon/responder.py"
  docker exec "$M" python3 -m py_compile /opt/plutus-mon/responder.py && echo "  responder.py compiles"
  docker exec "$M" pkill -f '[p]ython3 /opt/plutus-mon/responder.py' 2>/dev/null; sleep 1
  docker exec -d -e MON_DATA=/var/lib/plutus-mon "$M" \
    sh -c 'exec python3 /opt/plutus-mon/responder.py >> /var/lib/plutus-mon/responder.log 2>&1'
  sleep 3
  docker exec "$M" sh -c 'tail -2 /var/lib/plutus-mon/responder.log' | sed 's/^/  /'
else
  echo "  responder.py not staged - skipped"
fi
echo "=== Suricata on the SPAN sink (eth1 <- R1 eth2 mirror) ==="
if docker exec "$M" ip link show eth1 >/dev/null 2>&1; then
  # Copies only: no address on eth1, promiscuous so frames for other MACs are kept.
  docker exec "$M" ip link set eth1 up promisc on
  docker exec "$M" sh -c 'kill $(cat /var/run/suricata.pid 2>/dev/null) 2>/dev/null; rm -f /var/run/suricata.pid; sleep 2'
  # -S = ONLY the lab rules (no ET Open: the VM has ~1.4 GB free).
  # -k none = don't drop on bad checksums (virtio/veth offload leaves them unset).
  docker exec "$M" suricata -D -i eth1 -k none --pidfile /var/run/suricata.pid \
    -S /etc/suricata/rules/plutus.rules -l /var/log/suricata \
    --set 'vars.address-groups.HOME_NET=[10.20.0.0/16]' \
    --set stream.memcap=64mb --set flow.memcap=64mb >/dev/null 2>&1
  sleep 8
  docker exec "$M" sh -c '[ -s /var/run/suricata.pid ] && kill -0 $(cat /var/run/suricata.pid) && echo "  suricata running (pid $(cat /var/run/suricata.pid))" || { echo "  SURICATA NOT RUNNING"; tail -5 /var/log/suricata/suricata.log; }'
  docker exec "$M" sh -c 'grep -m1 -o "[0-9]* rules successfully loaded" /var/log/suricata/suricata.log | sed "s/^/  /"'
  # Rolling full-packet capture of the same mirror, for reconstructing an attack from packets alone.
  echo "=== rolling PCAP ==="
  # (docker exec -d: a background job in a plain exec dies with the session.)
  docker exec "$M" sh -c 'mkdir -p /var/lib/plutus-mon/pcap && chmod 700 /var/lib/plutus-mon/pcap'
  if ! docker exec "$M" pgrep -x tcpdump >/dev/null; then
    docker exec -d "$M" sh -c 'exec tcpdump -i eth1 -n -s 0 -U -C 50 -W 40 -w /var/lib/plutus-mon/pcap/span.pcap >>/var/lib/plutus-mon/pcap/tcpdump.log 2>&1'
    sleep 3
  fi
  docker exec "$M" sh -c 'p=$(pgrep -x tcpdump) && echo "  capturing eth1 (pid $p) -> /var/lib/plutus-mon/pcap, ring 40 x 50 MB" || { echo "  TCPDUMP NOT RUNNING"; tail -3 /var/lib/plutus-mon/pcap/tcpdump.log; }'
else
  echo "  no eth1 on mon-01 - run scripts\\build-mon-span.ps1 first (rules 1-3 stay dark)"
fi

# The lab's own time source.
echo "=== lab time server ==="
if [ -f /tmp/mon/timeserver.py ]; then
  docker cp /tmp/mon/timeserver.py "$M:/opt/plutus-mon/timeserver.py"
  docker exec "$M" pkill -f '[p]ython3 /opt/plutus-mon/timeserver.py' 2>/dev/null; sleep 1
  docker exec -d "$M" sh -c 'exec python3 /opt/plutus-mon/timeserver.py >> /var/lib/plutus-mon/timeserver.log 2>&1'
  sleep 2
fi
docker exec "$M" sh -c 'p=$(pgrep -f "[p]ython3 /opt/plutus-mon/timeserver.py") && echo "  timeserver up (pid $p), udp/123 for 10.20.0.0/16" || { echo "  TIMESERVER NOT RUNNING"; tail -3 /var/lib/plutus-mon/timeserver.log; }'

echo "=== db-01 log shipping (rule 1: Postgres auth failures -> mon-01:514) ==="
D=GNS3.db-01.$P
if docker inspect -f '{{.State.Running}}' "$D" 2>/dev/null | grep -q true; then
  # BusyBox syslogd inside db-01 forwards to mon-01 FROM db-01's own address (DATA -> mon udp/514 is
  # already permitted by R1).
  docker exec "$D" sh -c 'pgrep -x syslogd >/dev/null || syslogd -R 10.20.40.10:514 -L -O /tmp/messages'
  # Postgres also logs to that local syslog. Saved in postgresql.auto.conf on
  # the data volume; log_destination needs only a reload, not a restart.
  docker exec "$D" psql -U postgres -tAc "ALTER SYSTEM SET log_destination = 'stderr,syslog'" >/dev/null
  docker exec "$D" psql -U postgres -tAc "SELECT pg_reload_conf()" >/dev/null
  docker exec "$D" sh -c 'pgrep -x syslogd >/dev/null && echo "  syslogd forwarding to 10.20.40.10:514" || echo "  DB SYSLOGD NOT RUNNING"'
  docker exec "$D" psql -U postgres -tAc "SHOW log_destination" | sed 's/^/  log_destination = /'
else
  echo "  db-01 not running - rule 1 has no DB evidence"
fi

echo "=== health (from inside mon-01) ==="
docker exec "$M" sh -c 'curl -s -m 5 http://127.0.0.1:8080/health' | sed 's/^/  /'; echo
docker exec "$M" sh -c 'netstat -lnu 2>/dev/null | grep -q ":514 " && echo "  udp/514 listening" || echo "  udp/514 NOT listening"'
echo "MON-DEPLOY-DONE"
