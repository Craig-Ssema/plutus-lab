#!/usr/bin/env python3
"""
Offline test for correlator.py. Starts the correlator on high ports, sends it
syslog and Suricata events, and checks which incidents fire. Each rule has a
positive case and a below-threshold negative case.

Run: python monitoring/tests/test_correlator.py
"""

import json, os, socket, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
SYSLOG, HTTP = 15514, 18080
tmp = tempfile.mkdtemp(prefix='plutus-mon-test-')
EVE = os.path.join(tmp, 'eve.json')
env = dict(os.environ, MON_DATA=tmp, MON_EVE=EVE,
           MON_SYSLOG_PORT=str(SYSLOG), MON_HTTP_PORT=str(HTTP), PYTHONUNBUFFERED='1')
proc = subprocess.Popen([sys.executable, os.path.join(HERE, '..', 'correlator.py')], env=env,
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
SEV = {'info': 6, 'low': 5, 'medium': 4, 'high': 3, 'critical': 2}

def ship(kind, severity='info', **fields):
    """Same frame as siem.js: <PRI>1 TS HOST APP PID MSGID [plutus@47110 ...] MSG"""
    esc = lambda v: str(v).replace('\\', '\\\\').replace(']', '\\]').replace('"', '\\"')
    sd = ' '.join(f'{k}="{esc(v)}"' for k, v in fields.items() if v is not None)
    ts = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
    msg = f'<{10 * 8 + SEV[severity]}>1 {ts} api-01 plutus-api 42 {kind} [plutus@47110 {sd}] {kind}'
    sock.sendto(msg.encode(), ('127.0.0.1', SYSLOG))

def raw(text):
    sock.sendto(text.encode(), ('127.0.0.1', SYSLOG))

def eve(**rec):
    # Suricata's own timestamp format, e.g. 2026-10-08T18:30:00.123456+0000
    rec.setdefault('timestamp', datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f+0000'))
    with open(EVE, 'a', encoding='utf-8') as f:
        f.write(json.dumps(rec) + '\n')

def get(path):
    with urllib.request.urlopen(f'http://127.0.0.1:{HTTP}{path}', timeout=5) as r:
        return r.read().decode()

def incidents():
    return json.loads(get('/api/incidents'))

def keys():
    return {(i['rule'], i['key']): i for i in incidents()}

failures = []

def check(label, ok):
    print(('  PASS  ' if ok else '  FAIL  ') + label)
    if not ok:
        failures.append(label)

try:
    for _ in range(50):                                   # wait for the status page
        try:
            get('/health'); break
        except OSError:
            time.sleep(0.2)
    open(EVE, 'w').close()                                # Suricata "starts" after us
    time.sleep(1)

    print('negative cases (below threshold / allowed traffic - must NOT fire)')
    for _ in range(4):
        ship('auth.login_failed', 'low', user='u-alice', ip='192.0.2.10', subject='alice@lab', failure='bad_password')
    for _ in range(2):
        ship('authz.denied', 'medium', user='u-bob', ip='10.20.10.5', subject='/api/admin/users', need='admin')
    raw('<11>Oct  8 18:00:00 db-01 postgres[123]: FATAL:  password authentication failed for user "plutus"')
    eve(event_type='flow', src_ip='10.20.20.20', dest_ip='10.20.30.30', dest_port=5432, proto='TCP')
    ship('competition.join', 'low', user='u-p1', ip='10.20.10.99', subject='competition:7')
    ship('competition.join', 'low', user='u-p2', ip='10.20.10.99', subject='competition:7')
    # R8 negatives: an outside visitor's flow to web-01 (src is the visitor), and a
    # non-server DMZ host (kali-01) going out - neither is a SERVER starting a connection.
    eve(event_type='flow', src_ip='198.51.100.20', dest_ip='10.20.10.10', dest_port=443, proto='TCP')
    eve(event_type='flow', src_ip='10.20.10.66', dest_ip='1.1.1.1', dest_port=443, proto='TCP')
    eve(event_type='flow', src_ip='10.20.20.20', dest_ip='224.0.0.251', dest_port=5353, proto='UDP')
    time.sleep(1.5)
    k = keys()
    check('R8: outside visitor -> web-01, kali-01 -> internet, multicast all stay quiet',
          not any(r == 'R8' for r, _ in k))
    check('R4: 4 failures on one account stay quiet (threshold 5)', ('R4', 'acct:alice@lab') not in k)
    check('R6: 2 plain denials stay quiet (burst 3, no other user named)', ('R6', 'actor:u-bob') not in k)
    check('R1: DB auth failure with no prior DMZ->DATA attempt stays quiet', not any(r == 'R1' for r, _ in k))
    check('R3: api-01 -> db-01:5432 is allowed traffic', not any(r == 'R3' for r, _ in k))
    check('R7: 2 joins from one address stay quiet (threshold 3)', ('R7', 'puppet:10.20.10.99') not in k)

    print('positive cases (must fire)')
    ship('auth.login_failed', 'low', user='u-alice', ip='192.0.2.10', subject='alice@lab', failure='bad_password')
    for n in range(5):
        ship('auth.login_failed', 'low', ip='10.20.10.66', subject=f'user{n}@lab', failure='no_such_user')
    ship('auth.credential_stuffing', 'high', ip='198.51.100.7', subject='ip:198.51.100.7', distinct_accounts=12, failures=40)
    ship('auth.dormant_reactivated', 'high', user='u-dorm', ip='10.20.10.66', subject='dormant@lab', days_dormant=400, threshold_days=90)
    # R9 the app's new-place verdict fires; a plain correct sign-in does not.
    ship('auth.new_source', 'medium', user='u-alice9', ip='10.20.10.66', subject='alice@lab',
         known_ips='10.20.40.5', days=30, active_elsewhere=0)
    ship('auth.new_source', 'high', user='u-bob9', ip='10.20.10.66', subject='bob@lab',
         known_ips='10.20.40.5', days=30, active_elsewhere=1)
    ship('auth.login_ok', 'info', user='u-carol9', ip='10.20.10.66', subject='carol@lab')
    ship('apikey.created', 'low', user='u-carol9', ip='10.20.10.66', subject='plk_test')
    ship('authz.denied', 'medium', user='u-alice', ip='10.20.10.5', subject='ws:user:u-bob-1234', action='subscribe')
    ship('authz.denied', 'medium', user='u-eve', ip='10.20.10.8', subject='positions:bob', note='cross-user portfolio read')
    for p in ('/api/orders/9', '/api/orders/10', '/api/orders/11'):
        ship('authz.denied', 'medium', user='u-mallory', ip='10.20.10.6', subject=p)
    ship('order.after_close', 'high', user='u-carol', ip='10.20.10.7', subject='competition:7', symbol='BTC', side='buy')
    ship('competition.join', 'low', user='u-p3', ip='10.20.10.99', subject='competition:7')
    eve(event_type='alert', src_ip='10.20.10.66', dest_ip='10.20.20.20', dest_port=22, proto='TCP',
        alert={'signature_id': 1000103, 'signature': 'PLUTUS R2 SYN port scan', 'severity': 2, 'category': 'Attempted Information Leak'})
    for port in range(1000, 1015):
        eve(event_type='flow', src_ip='10.20.10.77', dest_ip='10.20.20.20', dest_port=port, proto='TCP')
    eve(event_type='alert', src_ip='10.20.10.66', dest_ip='10.20.30.30', dest_port=5432, proto='TCP',
        alert={'signature_id': 1000101, 'signature': 'PLUTUS R3 direct Postgres attempt from outside APP', 'severity': 1})
    eve(event_type='alert', src_ip='10.20.10.66', dest_ip='10.20.30.30', dest_port=22, proto='TCP',
        alert={'signature_id': 1000102, 'signature': 'PLUTUS R1 DMZ to DATA attempt', 'severity': 2})
    eve(event_type='alert', src_ip='10.20.30.30', dest_ip='1.1.1.1', dest_port=443, proto='TCP',
        alert={'signature_id': 1000104, 'signature': 'PLUTUS R8 server egress attempt (tcp)', 'severity': 2})
    eve(event_type='flow', src_ip='10.20.20.20', dest_ip='8.8.8.8', dest_port=53, proto='UDP')
    time.sleep(1.5)
    k = keys()
    check('R8: db-01 -> internet (signature) fires', ('R8', 'src:10.20.30.30') in k)
    check('R8: api-01 -> 8.8.8.8 DNS (flow record, no signature) fires', ('R8', 'src:10.20.20.20') in k)
    for port in range(2000, 2020):          # late flow records after the R2 fallback opened
        eve(event_type='flow', src_ip='10.20.10.77', dest_ip='10.20.20.20', dest_port=port, proto='TCP')
    raw('<11>Oct  8 18:00:05 db-01 postgres[124]: FATAL:  password authentication failed for user "plutus"')
    ship('auth.credential_stuffing', 'high', ip='198.51.100.7', subject='ip:198.51.100.7', distinct_accounts=15, failures=55)
    time.sleep(1.5)
    k = keys()
    check('R4: 5th failure on one account fires', ('R4', 'acct:alice@lab') in k)
    check('R4: 5 accounts from one address fires', ('R4', 'ip:10.20.10.66') in k)
    check('R4: app credential_stuffing verdict fires', ('R4', 'ip:198.51.100.7') in k)
    check('R4: repeat verdict is deduplicated (count 2, one incident)',
          k.get(('R4', 'ip:198.51.100.7'), {}).get('count') == 2)
    check('R5: dormant account fires', ('R5', 'user:u-dorm') in k)
    check('R9: sign-in from a new place fires (medium)',
          k.get(('R9', 'user:u-alice9'), {}).get('severity') == 'medium')
    check('R9: new place while in use elsewhere fires (high)',
          k.get(('R9', 'user:u-bob9'), {}).get('severity') == 'high'
          and 'in use elsewhere' in k.get(('R9', 'user:u-bob9'), {}).get('title', ''))
    check('R9: an ordinary sign-in and a new API key stay quiet',
          not any(key[1] == 'user:u-carol9' or 'u-carol9' in key[1] for key in k))
    check('R6: request naming another user fires', ('R6', 'actor:u-alice') in k)
    check('R6: 3 denials by one actor fires', ('R6', 'actor:u-mallory') in k)
    check('R6: positions:<other user> fires on the first try', ('R6', 'actor:u-eve') in k)
    check('R7: order after close fires', ('R7', 'order.after_close:u-carol') in k)
    check('R7: 3 accounts joining from one address fires', ('R7', 'puppet:10.20.10.99') in k)
    check('R2: lab scan signature fires', ('R2', 'src:10.20.10.66') in k)
    check('R2: 15 ports in 10 s (no signature) fires', ('R2', 'src:10.20.10.77') in k)
    check('R2: 20 late flow records do not inflate the open incident (count stays 1)',
          k.get(('R2', 'src:10.20.10.77'), {}).get('count') == 1)
    check('R3: Postgres attempt from the DMZ fires', ('R3', 'src:10.20.10.66') in k)
    check('R1: DMZ->DATA then DB auth failure fires', ('R1', 'db-01') in k)
    html = get('/')
    check('status page lists network AND app incidents', 'R2' in html and 'R5' in html)
    check('incidents.jsonl written', os.path.getsize(os.path.join(tmp, 'incidents.jsonl')) > 0)
    print(f'\n{len(incidents())} incidents total')
finally:
    proc.terminate()
    out = proc.communicate(timeout=5)[0]
    if failures:
        print('--- correlator output ---\n' + out)
print('ALL PASS' if not failures else f'{len(failures)} FAILED')
sys.exit(1 if failures else 0)
