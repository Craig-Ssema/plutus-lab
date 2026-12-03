# Demo: put the rules back to their defaults and unblock kali-01.
# Same as the last step of port-scan-demo.sh.
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P
echo '{}' | docker exec -i "$M" sh -c 'cat > /var/lib/plutus-mon/responder-modes.json'
docker exec -e MON_DATA=/var/lib/plutus-mon "$M" python3 /opt/plutus-mon/responder.py unblock 10.20.10.66 >/dev/null 2>&1
echo "$(date +%T) Reset done: rules back to defaults, kali-01 unblocked."
