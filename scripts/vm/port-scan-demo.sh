# Demo clip: an R2 port scan contained live while the SOC page is recorded.
# 15 s lead-in, scan, hold 30 s after the block, then unblock + modes back to defaults.
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P
K=GNS3.kali-01.$P
KALI=10.20.10.66
R() { docker exec -e MON_DATA=/var/lib/plutus-mon "$M" python3 /opt/plutus-mon/responder.py "$@"; }
modes() { echo "$1" | docker exec -i "$M" sh -c 'cat > /var/lib/plutus-mon/responder-modes.json'; }
reach() { docker exec "$K" sh -c 'ping -c 1 -W 1 10.20.10.1 >/dev/null 2>&1 && echo reaches || echo BLOCKED'; }
modes '{"R2":"auto"}'
echo "$(date +%T) R2 auto, scan in 15 s"
sleep 15
echo "$(date +%T) scan starts"
docker exec "$K" sh -c 'nmap -Pn -sS -n -p 1-200,3000 --max-retries 1 -T4 10.20.20.20 >/dev/null 2>&1' &
for i in $(seq 1 120); do [ "$(reach)" = BLOCKED ] && break; sleep 0.5; done
echo "$(date +%T) kali-01: $(reach)"
wait
sleep 30
R report | sed -n '/time to contain/,$p' | tail -3
modes '{}'
R unblock $KALI >/dev/null 2>&1
for i in $(seq 1 20); do [ "$(reach)" = reaches ] && break; sleep 1; done
echo "$(date +%T) cleanup: modes reset, kali-01 $(reach)"
echo CLIP-DONE
