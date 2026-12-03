-- Least-privilege role for the API. plutus_app can read and write rows but can't create
-- tables or roles. The audit log and order history are insert-only.
-- :app_password is passed in with psql -v.

-- NOSUPERUSER etc. are the defaults for CREATE ROLE, but they are spelled out so the grants are
-- easy to check.
CREATE ROLE plutus_app WITH
    LOGIN
    NOSUPERUSER
    NOCREATEDB
    NOCREATEROLE
    NOINHERIT
    NOREPLICATION
    NOBYPASSRLS
    PASSWORD :'app_password';

-- Connect and see the schema, nothing more.
GRANT CONNECT ON DATABASE plutus TO plutus_app;
GRANT USAGE   ON SCHEMA public   TO plutus_app;

-- Row access, table by table.
GRANT SELECT                         ON assets, asset_price_history TO plutus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    users, profiles, user_sessions, refresh_tokens, totp_factors, api_keys,
    orders, trades, watchlist, user_watchlist,
    posts, post_likes, follows,
    community_messages, direct_messages,
    groups, group_members, group_invites, group_messages,
    online_users
    TO plutus_app;

-- Append-only: the application writes history and audit rows and can never amend or remove them.
GRANT SELECT, INSERT ON login_history, user_deletion_audit TO plutus_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO plutus_app;

-- Nothing is granted for the future.

-- Revoke the implicit public grant so no future role inherits schema access.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT  USAGE ON SCHEMA public TO plutus_app;

-- PostgreSQL grants CONNECT on every database to PUBLIC by default, so GRANT CONNECT ON DATABASE
-- plutus alone does not stop plutus_app opening the postgres and template1 databases.
REVOKE CONNECT ON DATABASE postgres  FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;

-- Verification, as run.
