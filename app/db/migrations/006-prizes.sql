-- Entry fees, prize pools and payouts. These are play credits: they can't be bought,
-- withdrawn or transferred.

BEGIN;

-- The credit ledger.
CREATE TABLE credit_ledger (
    id         bigserial PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta      numeric NOT NULL,
    reason     text NOT NULL CHECK (reason IN (
                   'signup_grant',   -- starting credits for a new account
                   'entry_fee',      -- paid to enter a competition (negative)
                   'prize',          -- won from a settled pot (positive)
                   'refund',         -- competition cancelled
                   'adjustment'      -- admin correction, always explained
               )),
    -- What this row is about: a competition id, a payout id. Combined with
    -- reason it makes each economic event idempotent - see the index below.
    ref        text,
    memo       text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX credit_ledger_user_idx ON credit_ledger (user_id, created_at DESC);

-- Idempotency, enforced by the DATABASE rather than by remembering to check.
CREATE UNIQUE INDEX credit_ledger_once_idx
    ON credit_ledger (user_id, reason, ref)
    WHERE ref IS NOT NULL;

-- Prize configuration, per competition.
ALTER TABLE competitions
    ADD COLUMN entry_fee      numeric NOT NULL DEFAULT 0 CHECK (entry_fee >= 0),
    -- Seeded by the house so a competition is worth entering before anyone has.
    ADD COLUMN guaranteed_pot numeric NOT NULL DEFAULT 0 CHECK (guaranteed_pot >= 0),

    -- How the pot splits.
    ADD COLUMN rank_share     numeric NOT NULL DEFAULT 0.80
                              CHECK (rank_share   >= 0 AND rank_share   <= 1),
    ADD COLUMN risk_share     numeric NOT NULL DEFAULT 0.15
                              CHECK (risk_share   >= 0 AND risk_share   <= 1),
    ADD COLUMN rookie_share   numeric NOT NULL DEFAULT 0.05
                              CHECK (rookie_share >= 0 AND rookie_share <= 1),

    ADD COLUMN settled_at     timestamptz,
    ADD COLUMN settled_pot    numeric CHECK (settled_pot IS NULL OR settled_pot >= 0),

    -- The three shares must account for the whole pot.
    ADD CONSTRAINT competitions_shares_sum
        CHECK (rank_share + risk_share + rookie_share = 1);

-- What was actually paid, and why.
CREATE TABLE competition_payouts (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    competition_id uuid NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
    entry_id       uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
    category       text NOT NULL CHECK (category IN ('RANK','RISK','ROOKIE')),
    rank           integer,          -- place within that category
    amount         numeric NOT NULL CHECK (amount >= 0),
    -- The figures the award was computed from, frozen at settlement.
    basis          jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at     timestamptz NOT NULL DEFAULT now(),
    -- One prize per entry per category. This is what makes re-running
    -- settlement safe.
    UNIQUE (competition_id, entry_id, category)
);

CREATE INDEX competition_payouts_comp_idx
    ON competition_payouts (competition_id, category, rank);

-- Grants. Append-only for the ledger, per the reasoning at the top.
GRANT SELECT, INSERT         ON credit_ledger        TO plutus_app;
GRANT SELECT, INSERT, UPDATE ON competition_payouts  TO plutus_app;
GRANT USAGE, SELECT ON SEQUENCE credit_ledger_id_seq TO plutus_app;

COMMIT;
