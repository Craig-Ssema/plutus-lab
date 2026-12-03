-- Main-wallet trading moves to the server: fees, order kinds and trigger prices.
-- The order history is insert-only for the app role.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS fee        numeric NOT NULL DEFAULT 0 CHECK (fee >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_kind text    NOT NULL DEFAULT 'market';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS trigger_price numeric;          -- the limit/stop price asked for
DO $$ BEGIN
  ALTER TABLE orders ADD CONSTRAINT orders_kind_chk CHECK (order_kind IN ('market', 'limit', 'stop', 'auto_stop', 'auto_take'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The order history is a ledger: the app may add to it and read it, never rewrite or remove it.
GRANT SELECT, INSERT ON orders TO plutus_app;
REVOKE UPDATE, DELETE ON orders FROM plutus_app;
