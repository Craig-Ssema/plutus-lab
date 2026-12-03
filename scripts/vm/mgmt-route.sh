set -x
# Give virbr0 a second address inside VLAN 40 and route the lab through R1.
sudo ip addr add 10.20.40.5/24 dev virbr0 2>/dev/null || echo "addr already present"
sudo ip route replace 10.20.0.0/16 via 10.20.40.1 dev virbr0
# The analyst's own source address.
sudo ip addr add 10.20.40.6/24 dev virbr0 2>/dev/null || echo "analyst addr already present"
sudo iptables -t nat -C OUTPUT -d 10.20.40.6/32 -p tcp --dport 80 -j DNAT --to-destination 10.20.10.10:80 2>/dev/null \
  || sudo iptables -t nat -A OUTPUT -d 10.20.40.6/32 -p tcp --dport 80 -j DNAT --to-destination 10.20.10.10:80
sudo iptables -t nat -C POSTROUTING -m conntrack --ctorigdst 10.20.40.6 -o virbr0 -j SNAT --to-source 10.20.40.6 2>/dev/null \
  || sudo iptables -t nat -A POSTROUTING -m conntrack --ctorigdst 10.20.40.6 -o virbr0 -j SNAT --to-source 10.20.40.6
set +x
echo "=== virbr0 ==="
ip -4 -o addr show virbr0 | sed "s/^/  /"
echo "=== route ==="
ip route get 10.20.10.10 | sed "s/^/  /"
echo "=== can the VM reach the lab now? ==="
ping -c 2 -W 3 10.20.40.1  2>&1 | tail -2 | sed "s/^/  R1 gw    /"
ping -c 2 -W 3 10.20.10.10 2>&1 | tail -2 | sed "s/^/  web-01   /"
ping -c 2 -W 3 10.20.20.20 2>&1 | tail -2 | sed "s/^/  api-01   /"
echo "=== http ==="
timeout 6 curl -s -o /dev/null -w "  web-01 nginx  HTTP %{http_code}\n" http://10.20.10.10/
timeout 6 curl -s -w "\n" http://10.20.20.20:3000/api/health | sed "s/^/  api-01  /"