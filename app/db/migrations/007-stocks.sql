-- Stock instruments. Prices are placeholders until the price feed updates them.

BEGIN;

INSERT INTO assets (symbol, name, price, change_24h_percent, market_cap_usd, type)
VALUES
    ('AAPL',  'Apple Inc.',            1, 0, 1, 'stock'),
    ('MSFT',  'Microsoft Corporation', 1, 0, 1, 'stock'),
    ('NVDA',  'NVIDIA Corporation',    1, 0, 1, 'stock'),
    ('GOOGL', 'Alphabet Inc.',         1, 0, 1, 'stock'),
    ('AMZN',  'Amazon.com Inc.',       1, 0, 1, 'stock'),
    ('TSLA',  'Tesla Inc.',            1, 0, 1, 'stock'),
    ('META',  'Meta Platforms Inc.',   1, 0, 1, 'stock'),
    ('JPM',   'JPMorgan Chase & Co.',  1, 0, 1, 'stock')
ON CONFLICT (symbol) DO NOTHING;

-- Existing crypto rows were inserted before this mattered; make sure every
-- one of them is labelled, or the Markets page's filter drops them.
UPDATE assets SET type = 'crypto'
 WHERE type IS NULL OR type = ''
    OR symbol IN ('BTC','ETH','SOL','LINK','DOT','AVAX','ADA','DOGE');

COMMIT;
