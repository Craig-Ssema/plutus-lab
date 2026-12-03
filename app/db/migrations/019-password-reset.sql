-- Password reset flag. Set when an account is locked after a takeover; the old password
-- stops working until an admin sets a new one.

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_required boolean NOT NULL DEFAULT false;