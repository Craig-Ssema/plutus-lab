set -e
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
C="GNS3.api-01.$P"

# Lay the API out inside api-01 from the staging copy at /tmp/api.

VOL=$(docker inspect "$C" --format '{{range .Mounts}}{{if eq .Destination "/gns3volumes/opt/plutus-api"}}{{.Source}}{{end}}{{end}}')
if [ -z "$VOL" ]; then
  echo "ERROR: api-01 has no /opt/plutus-api volume."
  echo "Run scripts\\api-persist-volume.ps1 first."
  exit 1
fi
echo "=== volume on the VM ==="
echo "  $VOL"

echo ""
echo "=== staged on the VM ==="
ls /tmp/api | sed "s/^/  /"

if [ ! -d /tmp/api/node_modules ]; then
  echo "=== node_modules missing - installing (throwaway container, VM has internet) ==="
  docker run --rm -v /tmp/api:/app -w /app node:22-alpine \
    sh -c "npm install --omit=dev --no-audit --no-fund 2>&1 | tail -4"
fi
du -sh /tmp/api/node_modules | sed "s/^/  /"

echo ""
echo "=== copying into the volume ==="
sudo rm -rf "$VOL/src" "$VOL/node_modules" "$VOL/package.json"
sudo mkdir -p "$VOL/src"
sudo cp -a /tmp/api/src/.        "$VOL/src/"
sudo cp -a /tmp/api/package.json "$VOL/package.json"
sudo cp -a /tmp/api/node_modules "$VOL/node_modules"

echo ""
echo "=== what the CONTAINER sees ==="
docker exec "$C" sh -c '
  echo "/opt/plutus-api:"; ls /opt/plutus-api
  echo "src:";             ls /opt/plutus-api/src
  echo "src/routes:";      ls /opt/plutus-api/src/routes
  echo -n "deps: ";        ls /opt/plutus-api/node_modules | wc -l
' | sed "s/^/  /"
