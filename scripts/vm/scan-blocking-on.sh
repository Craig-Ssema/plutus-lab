# Demo: switch rule R2 (port scan) to automatic blocking, so a scan typed by
# hand on kali-01 gets blocked live. Same as the first step of port-scan-demo.sh.
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
M=GNS3.mon-01.$P
echo '{"R2":"auto"}' | docker exec -i "$M" sh -c 'cat > /var/lib/plutus-mon/responder-modes.json'
echo "$(date +%T) R2 is now AUTO. Type the nmap command in kali-01."
