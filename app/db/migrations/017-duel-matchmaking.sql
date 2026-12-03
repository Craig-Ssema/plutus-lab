-- Duel matchmaking queue and practice bots. Bots are labelled and can't sign in.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS is_bot boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS duel_queue (
    user_id                uuid        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    minutes                int         NOT NULL CHECK (minutes IN (15, 60, 1440, 4320)),
    queued_at              timestamptz NOT NULL DEFAULT now(),
    matched_competition_id uuid        REFERENCES competitions (id) ON DELETE CASCADE,
    matched_at             timestamptz
);
CREATE INDEX IF NOT EXISTS duel_queue_waiting ON duel_queue (minutes, queued_at) WHERE matched_competition_id IS NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON duel_queue TO plutus_app;

-- three practice bots, each with a different, simple, disclosed style
DO $$
DECLARE b record; uid uuid;
BEGIN
  FOR b IN SELECT * FROM (VALUES
      ('atlas_bot', 'Atlas (practice bot)', 'Practice bot. Follows the trend: buys what went up in the last few minutes, sells what fell.'),
      ('nova_bot',  'Nova (practice bot)',  'Practice bot. Contrarian: buys dips and sells rips.'),
      ('quill_bot', 'Quill (practice bot)', 'Practice bot. Small, careful trades; mostly holds.')) AS t(username, full_name, bio)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM profiles WHERE username = b.username) THEN
      INSERT INTO users (email, password_hash, email_verified_at)
           VALUES (b.username || '@bots.plutus.invalid', '!bot-account-cannot-sign-in', now())
        RETURNING id INTO uid;
      INSERT INTO profiles (id, username, full_name, bio, is_bot, dm_open)
           VALUES (uid, b.username, b.full_name, b.bio, true, false);
    END IF;
  END LOOP;
END $$;
