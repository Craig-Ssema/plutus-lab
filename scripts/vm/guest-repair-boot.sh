#!/bin/bash
# Run inside the GNS3 VM (through VMware Tools) when SSH doesn't come up after a boot.
# Repairs the data disk if it was left needing recovery, then restarts SSH and GNS3.

exec > /tmp/guest-diag.txt 2>&1
DEV=/dev/disk/by-label/GNS3-DATA-DISK
echo "state before: $(systemctl is-system-running)"
if findmnt /opt >/dev/null; then
  echo "/opt already mounted - no disk repair needed"
else
  echo "/opt NOT mounted - repairing the data disk (journal replay)"
  sudo -n fsck.ext4 -y -f "$DEV" 2>&1 | tail -12
  echo "fsck exit: ${PIPESTATUS[0]} (0 clean, 1 fixed)"
  sudo -n systemctl reset-failed
  sudo -n mount /opt && echo "/opt mounted"
fi
sudo -n systemctl start multi-user.target
sudo -n systemctl start ssh.socket ssh.service
sleep 5
echo "state after: $(systemctl is-system-running)"
ss -ltn | grep -E ':(22|80)\b'
