-- Privacy settings: whether holdings show on the public profile (off by default)
-- and whether people you don't follow can message you.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS show_holdings boolean NOT NULL DEFAULT false;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS dm_open       boolean NOT NULL DEFAULT true;
