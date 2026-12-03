-- Invite codes for signing up through the public link.

CREATE TABLE IF NOT EXISTS invite_codes (
    code        text        PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{8,24}$'),
    note        text,
    max_uses    int         NOT NULL DEFAULT 1 CHECK (max_uses > 0),
    uses        int         NOT NULL DEFAULT 0 CHECK (uses >= 0),
    expires_at  timestamptz,
    disabled    boolean     NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invite_uses (
    code     text        NOT NULL REFERENCES invite_codes (code) ON DELETE CASCADE,
    user_id  uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    used_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (code, user_id)
);

-- The app can check and count a code and record who used it; it cannot make
-- codes (that is the admin script, as postgres).
GRANT SELECT, UPDATE (uses) ON invite_codes TO plutus_app;
GRANT SELECT, INSERT ON invite_uses TO plutus_app;
