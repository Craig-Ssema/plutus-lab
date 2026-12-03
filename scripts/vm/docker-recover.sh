# Containerd died under dockerd, which killed every container while leaving the daemon reporting
# "active" and GNS3 still believing its nodes were started.
echo "=== restarting containerd, then docker ==="
sudo systemctl restart containerd
sleep 3
sudo systemctl restart docker
sleep 5

echo "  containerd: $(sudo systemctl is-active containerd)"
echo "  docker    : $(sudo systemctl is-active docker)"

echo ""
echo "=== can docker actually run something now? ==="
docker run --rm alpine:latest true 2>/dev/null && echo "  yes" || {
  docker run --rm node:22-alpine true 2>/dev/null && echo "  yes (node image)" \
    || echo "  NO - docker still cannot start a container"
}

echo ""
echo "=== containers ==="
docker ps -a --format '  {{.Names}}  {{.Status}}' | head
