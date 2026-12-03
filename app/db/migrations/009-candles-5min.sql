-- Adds 5-minute candles for the 1-day chart.

ALTER TABLE asset_candles DROP CONSTRAINT IF EXISTS asset_candles_resolution_check;
ALTER TABLE asset_candles ADD CONSTRAINT asset_candles_resolution_check
      CHECK (resolution IN ('5min', 'hour', 'day'));
