-- One of each new public format, so the Compete page has something to show the day 010 lands.

-- Sprint: 24 hours, starting now.
INSERT INTO competitions (name, description, starts_at, ends_at, starting_balance,
                          status, created_by, format, entry_fee, guaranteed_pot)
SELECT 'Daily Sprint',
       'Twenty-four hours, every coin and stock, $10,000 each. Fast feedback on every decision.',
       now(), now() + interval '24 hours', 10000, 'RUNNING',
       (SELECT id FROM users WHERE is_admin ORDER BY created_at LIMIT 1),
       'SPRINT', 25, 500
WHERE NOT EXISTS (SELECT 1 FROM competitions WHERE name = 'Daily Sprint');

-- Crash Cup: the week FTX collapsed, 6-13 November 2022, replayed over 48 real hours (3.5 market
-- hours per real hour).
INSERT INTO competitions (name, description, starts_at, ends_at, starting_balance,
                          status, created_by, format, entry_fee, guaranteed_pot,
                          allowed_symbols, replay_from, replay_to, replay_label)
SELECT 'Crash Cup: FTX week',
       'Trade the real week FTX collapsed, from 6 November 2022, at 3.5x speed. The future is hidden: prices arrive only as the replay clock reaches them.',
       now(), now() + interval '48 hours', 10000, 'RUNNING',
       (SELECT id FROM users WHERE is_admin ORDER BY created_at LIMIT 1),
       'REPLAY', 50, 1500,
       ARRAY['BTC','ETH','SOL','LINK','DOT','AVAX','ADA','DOGE'],
       '2022-11-06T00:00:00Z', '2022-11-13T00:00:00Z', 'FTX collapse, November 2022'
WHERE NOT EXISTS (SELECT 1 FROM competitions WHERE name = 'Crash Cup: FTX week');

SELECT name, format, status, starts_at::timestamp(0), ends_at::timestamp(0)
  FROM competitions ORDER BY created_at;
