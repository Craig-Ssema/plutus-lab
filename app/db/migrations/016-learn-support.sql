-- Learn page progress and support messages that admins can read and answer.

CREATE TABLE IF NOT EXISTS guide_progress (
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    guide       text NOT NULL,                 -- guide slug, defined in the web app
    sections    text[] NOT NULL DEFAULT '{}',  -- section ids read
    finished_at timestamptz,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, guide)
);

CREATE TABLE IF NOT EXISTS support_tickets (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
    subject     text NOT NULL CHECK (length(subject) BETWEEN 3 AND 140),
    message     text NOT NULL CHECK (length(message) BETWEEN 10 AND 4000),
    page        text,                          -- where they were when they asked
    status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
    reply       text,
    replied_by  uuid REFERENCES users(id) ON DELETE SET NULL,
    replied_at  timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_tickets_user_idx ON support_tickets (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_open_idx ON support_tickets (created_at) WHERE status = 'open';

GRANT SELECT, INSERT, UPDATE, DELETE ON guide_progress TO plutus_app;
GRANT SELECT, INSERT, UPDATE ON support_tickets TO plutus_app;
