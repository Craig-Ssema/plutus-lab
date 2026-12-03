-- Market news articles, fetched on the server by the price feed. The browser only reads
-- them through the API.

CREATE TABLE IF NOT EXISTS news_articles (
    id           bigserial PRIMARY KEY,
    provider     text NOT NULL DEFAULT 'finnhub',
    provider_id  text NOT NULL,
    headline     text NOT NULL,
    summary      text,
    source       text,
    url          text NOT NULL,
    image_url    text,
    category     text,                       -- general | crypto | company
    related      text[] NOT NULL DEFAULT '{}',
    published_at timestamptz NOT NULL,
    fetched_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, provider_id)
);
CREATE INDEX IF NOT EXISTS news_articles_published_idx ON news_articles (published_at DESC);
CREATE INDEX IF NOT EXISTS news_articles_related_idx ON news_articles USING gin (related);

-- Read-only for the app: only the feeder (as postgres) writes news.
GRANT SELECT ON news_articles TO plutus_app;
