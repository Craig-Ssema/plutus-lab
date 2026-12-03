set -e
P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
C="GNS3.web-01.$P"

echo "=== staged bundle ==="
find /tmp/ui -type f | sed "s/^/  /" | head -20

# Web-01 has no extra_volumes, so nginx's html dir is in the container's writable layer and does
# NOT survive a node restart - same trap that ate the API.
echo ""
echo "=== deploying ==="
docker exec "$C" sh -c 'rm -rf /usr/share/nginx/html/* /usr/share/nginx/html/.[!.]* 2>/dev/null; true'
docker cp /tmp/ui/. "${C}:/usr/share/nginx/html/"

# TLS for the single inbound internet rule (FW1 WAN -> web-01:443).
PKI="$HOME/plutus-pki"
if [ ! -s "$PKI/web-01.crt" ]; then
  echo "=== creating the lab CA and web-01's certificate (first run only) ==="
  mkdir -p "$PKI" && chmod 700 "$PKI"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 \
    -keyout "$PKI/ca.key" -out "$PKI/ca.crt" -subj "/O=Plutus Lab/CN=Plutus Lab CA" 2>/dev/null
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$PKI/web-01.key" -out "$PKI/web-01.csr" -subj "/O=Plutus Lab/CN=web-01" 2>/dev/null
  printf 'subjectAltName=DNS:web-01,DNS:plutus.lab,IP:10.20.10.10\nextendedKeyUsage=serverAuth\n' > "$PKI/web-01.ext"
  openssl x509 -req -in "$PKI/web-01.csr" -CA "$PKI/ca.crt" -CAkey "$PKI/ca.key" -CAcreateserial \
    -days 825 -extfile "$PKI/web-01.ext" -out "$PKI/web-01.crt" 2>/dev/null
  chmod 600 "$PKI"/*.key
fi
docker exec "$C" mkdir -p /etc/nginx/certs
docker cp "$PKI/web-01.crt" "${C}:/etc/nginx/certs/web-01.crt"
docker cp "$PKI/web-01.key" "${C}:/etc/nginx/certs/web-01.key"
docker exec "$C" chmod 600 /etc/nginx/certs/web-01.key
docker cp /tmp/nginx.conf "${C}:/etc/nginx/conf.d/default.conf"

docker exec "$C" nginx -t 2>&1 | sed "s/^/  /"
docker exec "$C" nginx -s reload
sleep 2

# Egress allow-list exfiltration finding): web-01 may only open
# connections to api-01:3000. Pushed beside this script by deploy-web.ps1.
echo ""
echo "=== web-01 egress allow-list ==="
if [ -s /tmp/web01-egress.sh ]; then sh /tmp/web01-egress.sh; else echo "  /tmp/web01-egress.sh missing - NOT applied"; fi

echo ""
echo "=== what web-01 serves ==="
docker exec "$C" sh -c 'ls /usr/share/nginx/html; echo "assets:"; ls /usr/share/nginx/html/assets' | sed "s/^/  /"

echo ""
echo "=== through nginx, from the VM ==="
timeout 8 curl -s -o /dev/null -w "  /               HTTP %{http_code}  %{size_download} bytes  %{content_type}\n" http://10.20.10.10/
ASSET=$(docker exec "$C" sh -c 'ls /usr/share/nginx/html/assets | grep "\.js$" | head -1')
timeout 8 curl -s -o /dev/null -w "  /assets/js      HTTP %{http_code}  %{size_download} bytes\n" "http://10.20.10.10/assets/$ASSET"
timeout 8 curl -s -o /dev/null -w "  /dashboard      HTTP %{http_code}  (SPA fallback)\n" http://10.20.10.10/dashboard
echo -n "  /api/health     "
timeout 8 curl -s http://10.20.10.10/api/health
echo ""
echo -n "  /api/markets    "
timeout 8 curl -s http://10.20.10.10/api/markets | head -c 120
echo ""
