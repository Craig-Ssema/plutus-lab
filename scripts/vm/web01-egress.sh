#!/bin/sh
# Outbound allow-list inside web-01: the only new connection it may make is to the
# API (10.20.20.20:3000). Everything else is logged and refused.

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
C="GNS3.web-01.$P"
PID=$(docker inspect -f '{{.State.Pid}}' "$C" 2>/dev/null)
[ -n "$PID" ] && [ "$PID" != 0 ] || { echo "  web-01 is not running - egress rules not applied"; exit 0; }
ipt() { sudo -n nsenter -t "$PID" -n iptables "$@"; }

ipt -N PLUTUS_EGRESS 2>/dev/null || ipt -F PLUTUS_EGRESS
ipt -C OUTPUT -j PLUTUS_EGRESS 2>/dev/null || ipt -I OUTPUT 1 -j PLUTUS_EGRESS
ipt -A PLUTUS_EGRESS -o lo -j RETURN
ipt -A PLUTUS_EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
ipt -A PLUTUS_EGRESS -p tcp -d 10.20.20.20 --dport 3000 -j RETURN
ipt -A PLUTUS_EGRESS -m limit --limit 6/min -j LOG --log-prefix "PLUTUS-WEB01-EGRESS-DENY " --log-level 4
ipt -A PLUTUS_EGRESS -p tcp -j REJECT --reject-with tcp-reset
ipt -A PLUTUS_EGRESS -j REJECT --reject-with icmp-admin-prohibited
echo "  web-01 egress allow-list applied: $(ipt -S PLUTUS_EGRESS | grep -c '^-A') rules (only api-01:3000 + replies)"
