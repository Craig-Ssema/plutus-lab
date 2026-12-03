#!/bin/sh
# Creates the schema and loads the demo data. Used by docker compose (the
# db-init service); in the lab the same files are applied to db-01.
set -e
export PGPASSWORD="$POSTGRES_PASSWORD"
PSQL="psql -h db -U postgres -v ON_ERROR_STOP=1 -q"

if $PSQL -d plutus -tAc "SELECT 1 FROM users LIMIT 1" >/dev/null 2>&1; then
  echo "database already initialised"
  exit 0
fi

for f in /db/migrations/*.sql; do
  echo "applying $(basename "$f")"
  $PSQL -d plutus -v app_password="$PLUTUS_APP_PASSWORD" -f "$f"
done

if [ -f /seed/seed.sql ]; then
  echo "loading seed data"
  $PSQL -d plutus -f /seed/seed.sql
fi
$PSQL -d plutus -f /db/seed/competition-formats.sql
echo "database ready"
