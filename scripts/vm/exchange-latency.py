#!/usr/bin/env python3
"""
Measures round-trip time to each market data provider every 30 s, for the latency
panel on the security page. Public endpoints only, no keys.
"""

import json, subprocess, sys, time, urllib.request

M = 'GNS3.mon-01.4dd82f1f-b51e-4caa-bbc6-e2606f241f0d'
EVERY = 30
TARGETS = [
    ('Coinbase', 'https://api.coinbase.com/v2/prices/BTC-USD/spot'),
    ('Coinbase Exchange', 'https://api.exchange.coinbase.com/products/BTC-USD/ticker'),
    ('Kraken', 'https://api.kraken.com/0/public/Time'),
    ('Finnhub', 'https://finnhub.io/api/v1/'),          # no key: a 401 still measures the round trip
]
hist = {n: [] for n, _ in TARGETS}

def probe(url):
    t0 = time.time()
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'plutus-lab-latency/1'})
        with urllib.request.urlopen(req, timeout=8) as r:
            r.read(256)
            code = r.status
    except urllib.error.HTTPError as e:
        code = e.code
    except Exception as e:
        return None, type(e).__name__
    return round((time.time() - t0) * 1000, 1), code

def round_once():
    out = {'t': round(time.time(), 3), 'every_s': EVERY, 'from': 'GNS3 VM (management plane)', 'targets': []}
    for name, url in TARGETS:
        ms, code = probe(url)
        h = hist[name]
        h.append(ms)
        del h[:-20]
        ok = [x for x in h if x is not None]
        out['targets'].append({'name': name, 'ms': ms, 'status': code, 'median_ms': sorted(ok)[len(ok) // 2] if ok else None,
                               'hist': h[:]})
    return out

def push(doc):
    subprocess.run(['docker', 'exec', '-i', M, 'sh', '-c',
                    'cat > /var/lib/plutus-mon/exchange-latency.json.tmp && mv /var/lib/plutus-mon/exchange-latency.json.tmp /var/lib/plutus-mon/exchange-latency.json'],
                   input=json.dumps(doc).encode(), timeout=20, check=False)

if __name__ == '__main__':
    if sys.argv[1:] == ['once']:
        print(json.dumps(round_once(), indent=1))
        sys.exit(0)
    while True:
        t0 = time.time()
        try:
            push(round_once())
        except Exception as e:
            print('latency round failed: %s' % e, flush=True)
        time.sleep(max(5, EVERY - (time.time() - t0)))
