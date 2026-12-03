-- Recurring competitions. The (series, slot) pair is unique, so the scheduler can run
-- every minute without creating duplicates.

ALTER TABLE competitions
    ADD COLUMN IF NOT EXISTS series      text,
    ADD COLUMN IF NOT EXISTS series_slot timestamptz;

DO $$ BEGIN
  ALTER TABLE competitions
    ADD CONSTRAINT competitions_series_slot UNIQUE (series, series_slot);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

-- The scheduler's two hot queries: "what is due to start" and "what has
-- closed but not been paid".
CREATE INDEX IF NOT EXISTS competitions_open_start_idx
    ON competitions (starts_at) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS competitions_unsettled_idx
    ON competitions (ends_at) WHERE status = 'CLOSED' AND settled_at IS NULL;
