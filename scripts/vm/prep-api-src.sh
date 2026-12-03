set -e
# Clear the staging dir before a push so a file DELETED locally does not linger on the VM and get
# copied back into the container. scp -r merges; it does not mirror.
rm -rf /tmp/api/src
mkdir -p /tmp/api
echo "staging dir cleared: /tmp/api/src"
