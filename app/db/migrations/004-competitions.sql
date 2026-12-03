-- Competitions with server-owned wallets, holdings and orders.
-- The browser can ask to trade but never sets a price, balance or holding.

CREATE TABLE competitions (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name             text NOT NULL,
    description      text,
    rules_url        text,
    starts_at        timestamptz NOT NULL,
    ends_at          timestamptz NOT NULL,
    starting_balance numeric NOT NULL CHECK (starting_balance > 0),
    allowed_symbols  text[] NOT NULL DEFAULT '{}',
    max_participants integer CHECK (max_participants IS NULL OR max_participants > 0),
    status           text NOT NULL DEFAULT 'DRAFT'
                     CHECK (status IN ('DRAFT','OPEN','RUNNING','CLOSED')),
    created_by       uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_at > starts_at)
);

-- The UNIQUE constraint is the point of this table, per the design doc: one entry per user per
-- competition, enforced by the database rather than by hiding a button in the UI.
CREATE TABLE competition_entries (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    competition_id      uuid NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
    user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at           timestamptz NOT NULL DEFAULT now(),
    final_rank          integer,
    final_value         numeric,
    disqualified        boolean NOT NULL DEFAULT false,
    disqualified_reason text,
    suspended_at        timestamptz,     -- set by the responder
    suspended_reason    text,
    UNIQUE (competition_id, user_id)
);
CREATE INDEX competition_entries_user_idx ON competition_entries (user_id);

-- Separate from the entry so a balance write never touches entry metadata,
-- and so "who can change money" is one small table to reason about.
CREATE TABLE competition_wallets (
    entry_id   uuid PRIMARY KEY REFERENCES competition_entries(id) ON DELETE CASCADE,
    cash       numeric NOT NULL CHECK (cash >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE competition_holdings (
    entry_id uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
    symbol   text NOT NULL,
    quantity numeric NOT NULL CHECK (quantity >= 0),
    avg_cost numeric NOT NULL CHECK (avg_cost >= 0),
    PRIMARY KEY (entry_id, symbol)
);

-- Note what the client is NOT allowed to send: fill_price, price_source and price_asof are all
-- server-written. price_asof exists so a fill can be rejected when the quote is stale, which is
-- what stops stale-quote trading.
CREATE TABLE competition_orders (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entry_id      uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
    symbol        text NOT NULL,
    side          text NOT NULL CHECK (side IN ('BUY','SELL')),
    quantity      numeric NOT NULL CHECK (quantity > 0),
    order_type    text NOT NULL DEFAULT 'MARKET' CHECK (order_type IN ('MARKET','LIMIT')),
    limit_price   numeric CHECK (limit_price IS NULL OR limit_price > 0),
    status        text NOT NULL DEFAULT 'PENDING'
                  CHECK (status IN ('PENDING','FILLED','REJECTED','CANCELLED')),
    reject_reason text,
    submitted_at  timestamptz NOT NULL DEFAULT now(),
    filled_at     timestamptz,
    fill_price    numeric,
    price_source  text,
    price_asof    timestamptz,
    submitted_ip  inet,
    CHECK (order_type <> 'LIMIT' OR limit_price IS NOT NULL),
    CHECK (status <> 'FILLED' OR (fill_price IS NOT NULL AND filled_at IS NOT NULL))
);
CREATE INDEX competition_orders_entry_idx  ON competition_orders (entry_id, submitted_at DESC);
CREATE INDEX competition_orders_symbol_idx ON competition_orders (symbol, submitted_at DESC);
-- Wash-trade detection reads opposite sides of the same symbol from different
-- entries within seconds of each other; this index is what makes that cheap.
CREATE INDEX competition_orders_wash_idx
    ON competition_orders (symbol, submitted_at) WHERE status = 'FILLED';

-- Written by a job every 60s rather than recomputed per page load.
CREATE TABLE leaderboard_snapshots (
    competition_id  uuid NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
    taken_at        timestamptz NOT NULL,
    entry_id        uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
    rank            integer NOT NULL,
    portfolio_value numeric NOT NULL,
    return_pct      numeric NOT NULL,
    max_drawdown    numeric,
    trade_count     integer NOT NULL DEFAULT 0,
    PRIMARY KEY (competition_id, taken_at, entry_id)
);
CREATE INDEX leaderboard_snapshots_latest_idx
    ON leaderboard_snapshots (competition_id, taken_at DESC);
