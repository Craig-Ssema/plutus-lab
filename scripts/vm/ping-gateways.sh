# Is the lab actually routing yet? Used by start-lab.ps1 to poll rather
# than guess how long VyOS takes to boot.
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
A="GNS3.api-01.$P"

if docker exec "$A" sh -c 'ping -c 1 -W 2 10.20.20.1 >/dev/null 2>&1' 2>/dev/null; then
  echo "GATEWAY UP"
else
  echo "gateway not answering yet"
fi
