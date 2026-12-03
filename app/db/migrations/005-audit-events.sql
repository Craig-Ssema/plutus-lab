-- Application audit events read by the monitoring system. Insert-only for the app role,
-- so the record of an attack can't be erased through the app.

CREATE TABLE app_audit_events (
    id             bigserial PRIMARY KEY,
    occurred_at    timestamptz NOT NULL DEFAULT now(),
    kind           text NOT NULL,
    severity       text NOT NULL DEFAULT 'info'
                   CHECK (severity IN ('info','low','medium','high','critical')),
    actor_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
    actor_session  uuid,          -- NOT a foreign key on purpose: the event
                                  -- must outlive the session it describes,
                                  -- including one the responder just killed.
    actor_ip       inet,
    subject        text,          -- entry id, symbol, api key prefix, ...
    detail         jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX app_audit_events_time_idx ON app_audit_events (occurred_at DESC);
CREATE INDEX app_audit_events_kind_idx ON app_audit_events (kind, occurred_at DESC);
CREATE INDEX app_audit_events_ip_idx   ON app_audit_events (actor_ip, occurred_at DESC);
CREATE INDEX app_audit_events_user_idx ON app_audit_events (actor_user_id, occurred_at DESC);

-- The kinds the design doc calls for, written down so the emitter and the SIEM rules agree on
-- spelling.

-- Grants for 004 and 005.
GRANT SELECT, INSERT, UPDATE, DELETE ON
    competitions, competition_entries, competition_wallets,
    competition_holdings, competition_orders, leaderboard_snapshots
    TO plutus_app;

-- Append-only, like login_history: the app emits audit events and can never
-- amend or remove one.
GRANT SELECT, INSERT ON app_audit_events TO plutus_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO plutus_app;
