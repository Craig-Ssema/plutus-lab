-- Exchange candles (OHLCV) for the charts, written by the candle backfill job.
-- The app role can only read them.

CREATE TABLE IF NOT EXISTS asset_candles (
    asset_id    uuid        NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    resolution  text        NOT NULL CHECK (resolution IN ('hour', 'day')),
    bucket      timestamptz NOT NULL,
    open        numeric     NOT NULL,
    high        numeric     NOT NULL,
    low         numeric     NOT NULL,
    close       numeric     NOT NULL,
    volume      numeric,
    source      text        NOT NULL,
    fetched_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (asset_id, resolution, bucket),
    CHECK (high >= low AND high >= open AND high >= close
                       AND low  <= open AND low  <= close)
);

GRANT SELECT ON asset_candles TO plutus_app;
