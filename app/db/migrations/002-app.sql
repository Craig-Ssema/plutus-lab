-- Application tables: assets, prices, orders, watchlists, posts, messages and groups.
-- Access control is enforced in the API, not with row-level security.

-- Reference data. Public by design in both builds.
CREATE TABLE assets (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    symbol             text NOT NULL,
    name               text NOT NULL,
    price              numeric NOT NULL,
    change_24h_percent numeric NOT NULL,
    market_cap_usd     numeric NOT NULL,
    type               text NOT NULL,
    logo_url           text,
    created_at         timestamptz DEFAULT now(),
    updated_at         timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX assets_symbol_idx ON assets (symbol);

CREATE TABLE asset_price_history (
    id         bigserial PRIMARY KEY,
    asset_id   uuid REFERENCES assets(id) ON DELETE CASCADE,
    price      numeric NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_price_history_asset_idx ON asset_price_history (asset_id, created_at DESC);

-- profiles.id was a foreign key to auth.users; it now points at our own users.
CREATE TABLE profiles (
    id           uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    username     text UNIQUE,
    full_name    text,
    avatar_url   text,
    website      text,
    phone_number text,
    bio          text,
    created_at   timestamptz DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT timezone('utc', now())
);
-- NOTE phone_number stays in this table to match the frontend, but the public profile endpoint
-- MUST select an explicit column list.

-- DIVERGENCE 1: orders.user_id was NULLABLE in the live project.
CREATE TABLE orders (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id   uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type       text NOT NULL CHECK (type IN ('buy','sell')),
    price      numeric NOT NULL CHECK (price > 0),
    amount     numeric NOT NULL CHECK (amount > 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_user_idx  ON orders (user_id, created_at DESC);
CREATE INDEX orders_asset_idx ON orders (asset_id, created_at DESC);

CREATE TABLE trades (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id       uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
    price          numeric NOT NULL,
    amount         numeric NOT NULL,
    taker_order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trades_asset_idx ON trades (asset_id, created_at DESC);

CREATE TABLE watchlist (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset_id   uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    created_at timestamptz DEFAULT now(),
    UNIQUE (user_id, asset_id)
);

CREATE TABLE user_watchlist (
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    symbol     text NOT NULL,
    name       text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, symbol)
);

CREATE TABLE posts (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content    text NOT NULL DEFAULT '',
    image_url  text,
    trade_data jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX posts_user_idx    ON posts (user_id, created_at DESC);
CREATE INDEX posts_created_idx ON posts (created_at DESC);

CREATE TABLE post_likes (
    post_id    uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (post_id, user_id)
);

CREATE TABLE follows (
    follower_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    following_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (follower_id, following_id),
    CHECK (follower_id <> following_id)
);
CREATE INDEX follows_following_idx ON follows (following_id);

CREATE TABLE community_messages (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel    text NOT NULL DEFAULT 'general',
    message    text NOT NULL,
    type       text DEFAULT 'message',
    image_url  text,
    trade_data jsonb,
    created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
    updated_at timestamptz DEFAULT timezone('utc', now())
);
CREATE INDEX community_messages_channel_idx ON community_messages (channel, created_at DESC);
CREATE INDEX community_messages_user_idx    ON community_messages (user_id, created_at DESC);

-- DIVERGENCE 2: edited_at exists so an edit is visible rather than silent.
CREATE TABLE direct_messages (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message     text NOT NULL,
    read        boolean DEFAULT false,
    image_url   text,
    created_at  timestamptz NOT NULL DEFAULT timezone('utc', now()),
    updated_at  timestamptz DEFAULT timezone('utc', now()),
    edited_at   timestamptz,
    CHECK (sender_id <> receiver_id)
);
CREATE INDEX direct_messages_pair_idx ON direct_messages (sender_id, receiver_id, created_at DESC);
CREATE INDEX direct_messages_inbox_idx ON direct_messages (receiver_id, created_at DESC);

CREATE TABLE groups (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text NOT NULL,
    description text,
    avatar_url  text,
    is_private  boolean NOT NULL DEFAULT false,
    created_by  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE group_members (
    group_id  uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role      text NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, user_id)
);
CREATE INDEX group_members_user_idx ON group_members (user_id);
-- NOTE: the live project needed a SECURITY DEFINER is_group_member here because an RLS policy on
-- group_members had to read group_members and would recurse.

CREATE TABLE group_invites (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id   uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    inviter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invitee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (group_id, invitee_id)
);

CREATE TABLE group_messages (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id   uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message    text NOT NULL DEFAULT '',
    image_url  text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX group_messages_group_idx ON group_messages (group_id, created_at DESC);

CREATE TABLE online_users (
    user_id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_seen timestamptz NOT NULL DEFAULT timezone('utc', now())
);

-- DIVERGENCE 3: performed_by is set by the backend from the session, never from a request
-- parameter.
CREATE TABLE user_deletion_audit (
    id           bigserial PRIMARY KEY,
    target_user  uuid NOT NULL,
    performed_by uuid,
    hard_delete  boolean NOT NULL DEFAULT false,
    details      jsonb,
    created_at   timestamptz NOT NULL DEFAULT now()
);
