#!/bin/bash
# Read-only: why are sshd and gns3server not listening after boot?
# Run INSIDE the GNS3 VM via VMware Tools (no SSH needed). Writes /tmp/guest-diag.txt
exec > /tmp/guest-diag.txt 2>&1
echo "=== system state ==="; systemctl is-system-running
echo "=== failed units ==="; systemctl --failed --no-pager --no-legend
echo "=== jobs still waiting ==="; systemctl list-jobs --no-pager | head -15
echo "=== ssh / gns3 units ==="; systemctl --no-pager --no-legend list-units 'ssh*' 'gns3*' --all
echo "=== listening ports ==="; ss -ltn
echo "=== disks / mounts ==="; lsblk -o NAME,SIZE,FSTYPE,MOUNTPOINTS; echo; grep -v '^#' /etc/fstab
echo "=== disk space ==="; df -h / /opt 2>/dev/null
echo "=== recent errors this boot ==="; journalctl -b -p err --no-pager 2>&1 | tail -30
echo "=== kernel fs messages ==="; dmesg 2>&1 | grep -iE 'ext4|xfs|fsck|error|readonly|read-only|I/O' | tail -15
echo "=== done ==="
