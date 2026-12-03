-- Identity: users, sessions, refresh tokens, sign-in history and API keys.

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email

-- Replaces auth.users. password_hash is Argon2id and nothing else; the column is deliberately not
-- called "password" so a stray SELECT * in a log reads as obviously-a-hash rather than obviously-
-- a-secret.
CREATE TABLE users (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email               citext NOT NULL UNIQUE,
    password_hash       text   NOT NULL,
    email_verified_at   timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    deleted_at          timestamptz,
    is_admin            boolean NOT NULL DEFAULT false
);
CREATE INDEX users_active_idx ON users (email) WHERE deleted_at IS NULL;

-- Builds the account security page; 's responder KILLS A SESSION from it.
CREATE TABLE user_sessions (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_seen_at    timestamptz NOT NULL DEFAULT now(),
    expires_at      timestamptz NOT NULL,
    revoked_at      timestamptz,
    revoked_reason  text,            -- 'user', 'responder', 'expired', 'password_change'
    ip              inet,
    user_agent      text
);
CREATE INDEX user_sessions_user_idx   ON user_sessions (user_id);
CREATE INDEX user_sessions_active_idx ON user_sessions (user_id)
    WHERE revoked_at IS NULL;

-- Refresh tokens ROTATE: each use issues a new one and marks the old used. rotated_to makes reuse
-- detectable - a second presentation of an already rotated token means the token was stolen, and
-- the whole chain is revoked.
CREATE TABLE refresh_tokens (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id   uuid NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE,
    token_hash   text NOT NULL UNIQUE,
    issued_at    timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,
    used_at      timestamptz,
    rotated_to   uuid REFERENCES refresh_tokens(id)
);
CREATE INDEX refresh_tokens_session_idx ON refresh_tokens (session_id);

CREATE TABLE totp_factors (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    secret       text NOT NULL,
    confirmed_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id)
);

-- Login history: the baseline the behaviour rules compare against (new place, dormant account).
CREATE TABLE login_history (
    id          bigserial PRIMARY KEY,
    user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
    email_tried citext,
    succeeded   boolean NOT NULL,
    failure     text,              -- 'no_such_user', 'bad_password', 'totp', 'locked'
    ip          inet,
    user_agent  text,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_history_user_idx ON login_history (user_id, created_at DESC);
CREATE INDEX login_history_ip_idx   ON login_history (ip, created_at DESC);

-- Scoped, read-only public API keys with per-key rate limits.
CREATE TABLE api_keys (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            text NOT NULL,
    key_prefix      text NOT NULL UNIQUE,
    key_hash        text NOT NULL,
    scopes          text[] NOT NULL DEFAULT '{}',
    rate_limit_per_min integer NOT NULL DEFAULT 60,
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_used_at    timestamptz,
    revoked_at      timestamptz,
    revoked_reason  text
);
CREATE INDEX api_keys_user_idx ON api_keys (user_id);
