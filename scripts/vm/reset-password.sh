#!/bin/sh
# Admin password reset. Run through scripts\reset-password.ps1, which fills in the email
# and password. Hashes inside api-01, then updates the password, clears the reset flag
# and ends every session in one transaction.

P=4dd82f1f-b51e-4caa-bbc6-e2606f241f0d
A=GNS3.api-01.$P; D=GNS3.db-01.$P
EMAIL='__EMAIL__'
HASH=$(printf '%s' '__NEWPW__' | docker exec -i -w /opt/plutus-api "$A" node --input-type=module -e "
import { readFileSync } from 'node:fs';
import { hash } from '@node-rs/argon2';
console.log(await hash(readFileSync(0, 'utf8'), { memoryCost: 19456, timeCost: 2, parallelism: 1 }));")
case "$HASH" in '$argon2id$'*) ;; *) echo "  hashing failed"; exit 1;; esac
docker exec -i "$D" psql -U postgres -d plutus -v ON_ERROR_STOP=1 -tA -v email="$EMAIL" -v h="$HASH" <<'SQL'
BEGIN;
CREATE TEMP TABLE t AS SELECT id, password_reset_required AS was FROM users
 WHERE lower(email) = lower(:'email') AND deleted_at IS NULL;
UPDATE users SET password_hash = :'h', password_reset_required = false, updated_at = now() WHERE id IN (SELECT id FROM t);
WITH s AS (UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'password_reset'
            WHERE user_id IN (SELECT id FROM t) AND revoked_at IS NULL RETURNING 1)
INSERT INTO app_audit_events (kind, severity, actor_user_id, subject, detail)
SELECT 'auth.password_reset', 'medium', t.id, :'email',
       jsonb_build_object('by', 'admin', 'was_locked', t.was, 'sessions_ended', (SELECT count(*) FROM s))
  FROM t;
SELECT CASE WHEN count(*) = 0 THEN '  no such account'
            ELSE '  password reset for ' || :'email' || ' (was locked: ' || bool_or(was) || ')' END FROM t;
COMMIT;
SQL
echo RESET-DONE