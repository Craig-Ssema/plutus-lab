-- Competition formats: Sprint (short), Duel (two players, private) and Replay
-- (a real past market played back faster than real time).

ALTER TABLE competitions
    ADD COLUMN format          text NOT NULL DEFAULT 'CLASSIC'
               CHECK (format IN ('CLASSIC', 'SPRINT', 'DUEL', 'REPLAY')),
    ADD COLUMN visibility      text NOT NULL DEFAULT 'PUBLIC'
               CHECK (visibility IN ('PUBLIC', 'PRIVATE')),
    -- DUEL: the one other person allowed in.
    ADD COLUMN invited_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    -- REPLAY: the historical window the competition clock walks through.
    ADD COLUMN replay_from     timestamptz,
    ADD COLUMN replay_to       timestamptz,
    ADD COLUMN replay_label    text;

ALTER TABLE competitions ADD CONSTRAINT competitions_replay_window CHECK (
    format <> 'REPLAY'
    OR (replay_from IS NOT NULL AND replay_to IS NOT NULL AND replay_from < replay_to));

ALTER TABLE competitions ADD CONSTRAINT competitions_duel_shape CHECK (
    format <> 'DUEL'
    OR (visibility = 'PRIVATE' AND invited_user_id IS NOT NULL
        AND max_participants = 2 AND invited_user_id <> created_by));

-- "Which duels am I in or invited to" is the common private-list query.
CREATE INDEX competitions_invited_idx ON competitions (invited_user_id)
    WHERE invited_user_id IS NOT NULL;
CREATE INDEX competitions_created_by_idx ON competitions (created_by);
