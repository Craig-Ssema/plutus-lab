#!/usr/bin/env python3
"""
Simulated normal users for the false-positive test: sign up, browse, post, chat,
trade at a human pace and mistype passwords now and then.

Usage: python3 benign_users.py USERS DURATION_S TAG
"""

import json, os, random, sys, threading, time, urllib.error, urllib.request

W = 'http://10.20.10.10'
N, DUR, TAG = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
SYMS = ['BTC', 'ETH', 'SOL', 'AAPL', 'MSFT', 'NVDA']
PW = lambda i: 'Benign-%s-%d-%s' % (TAG, i, os.urandom(4).hex())
lock = threading.Lock()
stats = {}

def req(method, path, token=None, body=None, timeout=20):
    h = {'content-type': 'application/json'}
    if token:
        h['authorization'] = 'Bearer ' + token
    r = urllib.request.Request(W + path, method=method, headers=h,
                               data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b'null')
        except ValueError:
            return e.code, None
    except Exception as e:
        return 0, str(e)

class User:
    def __init__(self, i):
        self.i, self.name = i, 'benign%s%d' % (TAG, i)
        self.email, self.pw = self.name + '@example.test', PW(i)
        self.tok = self.refresh = self.uid = None
        self.s = {'requests': 0, 'non2xx': {}, 'orders': 0, 'typos': 0, 'logins': 0}

    def call(self, m, p, body=None, auth=True):
        code, data = req(m, p, self.tok if auth else None, body)
        self.s['requests'] += 1
        if not 200 <= code < 300:
            self.s['non2xx'][str(code)] = self.s['non2xx'].get(str(code), 0) + 1
        if code == 401 and auth and self.refresh:      # access token expired: refresh like the SPA does
            c2, d2 = req('POST', '/api/auth/refresh', body={'refresh': self.refresh})
            if c2 == 200 and d2:
                self.tok, self.refresh = d2.get('access', self.tok), d2.get('refresh', self.refresh)
        return code, data

    def signup(self):
        code, d = self.call('POST', '/api/auth/register', {'email': self.email, 'password': self.pw,
                                                          'username': self.name}, auth=False)
        if code not in (200, 201) or not d:
            raise RuntimeError('signup %s -> %s %s' % (self.name, code, d))
        self.tok, self.refresh = d.get('access'), d.get('refresh')

    def login(self, typo=False):
        if typo:
            self.s['typos'] += 1
            self.call('POST', '/api/auth/login', {'email': self.email, 'password': self.pw[:-1]}, auth=False)
            time.sleep(random.uniform(2, 5))           # notices, retypes
        code, d = self.call('POST', '/api/auth/login', {'email': self.email, 'password': self.pw}, auth=False)
        if code == 200 and d:
            self.tok, self.refresh = d.get('access'), d.get('refresh')
            self.s['logins'] += 1

def browse(u, others):
    sym = random.choice(SYMS)
    for p in random.sample(['/api/markets', '/api/tape', '/api/competitions', '/api/feed', '/api/me',
                            '/api/me/positions', '/api/me/orders', '/api/me/performance', '/api/presence',
                            '/api/charts/%s' % sym, '/api/markets/%s/history' % sym, '/api/status',
                            '/api/users/%s' % random.choice(others).name, '/api/me/sessions'], k=random.randint(2, 5)):
        u.call('GET', p)
        time.sleep(random.uniform(0.3, 1.5))

def run(u, others, duel, end):
    while time.time() < end:
        roll = random.random()
        if roll < 0.55:
            browse(u, others)
        elif roll < 0.75 and duel:
            cid, held = duel
            side = 'SELL' if held.get(u.name) and random.random() < 0.4 else 'BUY'
            sym = random.choice(['BTC', 'ETH', 'SOL'])
            q = round(random.uniform(0.001, 0.02), 4) if sym == 'BTC' else round(random.uniform(0.01, 0.3), 3)
            code, _ = u.call('POST', '/api/competitions/%s/orders' % cid,
                             {'symbol': sym, 'side': side, 'quantity': q})
            if code in (200, 201):
                u.s['orders'] += 1
                held[u.name] = True
            u.call('GET', '/api/competitions/%s/leaderboard' % cid)
        elif roll < 0.82:
            u.call('POST', '/api/feed', {'content': random.choice(['gm', 'markets are quiet', 'watching SOL',
                                                                'nice duel', 'back later'])})
        elif roll < 0.87:
            u.call('POST', '/api/chat/general', {'message': random.choice(['hi all', 'anyone trading ETH?', 'lol'])})
        elif roll < 0.91:
            o = random.choice(others)
            u.call('GET', '/api/users/%s' % o.name)            # public profile, as the UI does (it never asks for another user's positions)
            u.call('POST', '/api/users/%s/follow' % (o.uid or o.name))
        elif roll < 0.95:
            u.call('POST', '/api/auth/logout', {'refresh': u.refresh})
            time.sleep(random.uniform(5, 15))
            u.login(typo=random.random() < 0.35)       # about a third of re-logins start with a typo
        else:
            time.sleep(random.uniform(10, 30))         # reading
        time.sleep(random.uniform(2, 8))

def main():
    users = [User(i) for i in range(N)]
    for u in users:
        u.signup()
        _, me = u.call('GET', '/api/me')
        u.uid = (me or {}).get('id') if isinstance(me, dict) else None
        time.sleep(random.uniform(1, 3))
    duels = {}
    for a, b in zip(users[0::2], users[1::2]):          # pairs play 1-hour duels (DUEL_HOURS = 1/24/72/168)
        code, d = a.call('POST', '/api/duels', {'hours': 1, 'opponent': b.name})
        cid = (d or {}).get('id') if isinstance(d, dict) else None
        if cid:
            b.call('POST', '/api/competitions/%s/join' % cid, {})
            duels[a.name] = duels[b.name] = (cid, {})
    end = time.time() + DUR
    th = [threading.Thread(target=run, args=(u, [o for o in users if o is not u], duels.get(u.name), end))
          for u in users]
    for t in th:
        t.start(); time.sleep(random.uniform(1, 4))
    for t in th:
        t.join()
    for u in users:
        print('  %-22s requests %4d  orders %2d  logins %d (typo first: %d)  non-2xx %s' % (
            u.name, u.s['requests'], u.s['orders'], u.s['logins'], u.s['typos'], json.dumps(u.s['non2xx'])))
    print('  duels: %d' % (len(duels) // 2))

if __name__ == '__main__':
    main()
