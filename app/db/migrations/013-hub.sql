-- Hub posts: sentiment (bull/bear), a verified trade from the poster's own orders,
-- replies and votes.

ALTER TABLE posts ADD COLUMN IF NOT EXISTS sentiment text;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS symbol    text;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS order_id  uuid REFERENCES orders(id) ON DELETE SET NULL;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS parent_id uuid REFERENCES posts(id) ON DELETE CASCADE;
DO $$ BEGIN
  ALTER TABLE posts ADD CONSTRAINT posts_sentiment_chk
    CHECK (sentiment IS NULL OR (sentiment IN ('bull', 'bear') AND symbol IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS posts_parent_idx ON posts (parent_id, created_at) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_symbol_idx ON posts (symbol, created_at DESC) WHERE symbol IS NOT NULL;

CREATE TABLE IF NOT EXISTS post_votes (
    post_id    uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vote       smallint NOT NULL CHECK (vote IN (-1, 1)),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (post_id, user_id)
);
INSERT INTO post_votes (post_id, user_id, vote, created_at)
SELECT post_id, user_id, 1, created_at FROM post_likes
ON CONFLICT DO NOTHING;

-- Fail-closed grants (see 003): the app gets exactly what the Hub needs.
GRANT SELECT, INSERT, UPDATE, DELETE ON post_votes TO plutus_app;
