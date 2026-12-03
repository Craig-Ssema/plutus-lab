# Restarts the API inside api-01 with its environment.
# Copy to restart-api.local.sh (git-ignored) and fill in the values from lab-secrets.local.ps1.
# deploy-api.ps1 and start-lab.ps1 run it on the GNS3 VM through gns3vm-run.bat.

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
C="GNS3.api-01.$P"

docker exec "$C" pkill -f '[n]ode src/server.js' 2>/dev/null; sleep 1
docker exec -d -w /opt/plutus-api \
  -e PGHOST=10.20.30.30 \
  -e PGUSER=plutus_app \
  -e PGPASSWORD='CHANGE_ME' \
  -e JWT_SECRET='CHANGE_ME_LONG_RANDOM' \
  -e CONTAIN_KEY='CHANGE_ME' \
  -e RESPONDER_CONSOLE_KEY='CHANGE_ME' \
  -e SIEM_ENABLED=1 \
  "$C" sh -c 'node src/server.js >> /var/log/plutus-api.log 2>&1'

sleep 2
docker exec "$C" wget -qO- http://127.0.0.1:3000/api/health && echo " api up"
