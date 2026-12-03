#!/usr/bin/env python3
"""
Plutus correlator. Runs on mon-01 and turns raw events into incidents.

Inputs:  syslog on UDP 514 (security events from the app) and Suricata's eve.json.
Output:  incidents in /var/lib/plutus-mon, served over HTTP on port 8080
         (/api/incidents, /api/events, /health).

Rules
  R1  DMZ->DATA attempt then a DB auth failure within 60 s   (network + db log)
  R2  port scan                                               (network)
  R3  direct connection to 5432 from outside the APP tier     (network)
  R4  credential stuffing                                     (app)
  R5  dormant account suddenly active                         (app)
  R6  cross-user resource request                             (app)
  R7  leaderboard abuse                                       (app)
  R8  a server started a connection outside the lab           (network, alert only)
  R9  sign-in from a new place                                (app)
"""

import gzip
import hmac
import ipaddress
import json
import os
import re
import socket
import threading
import time
from collections import defaultdict, deque
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DATA = os.environ.get('MON_DATA', '/var/lib/plutus-mon')
EVE = os.environ.get('MON_EVE', '/var/log/suricata/eve.json')
SYSLOG_PORT = int(os.environ.get('MON_SYSLOG_PORT', '514'))
HTTP_PORT = int(os.environ.get('MON_HTTP_PORT', '8080'))
# The admin console's door to the responder. Only api-01 (TCP peer,
# not a header) with the console key; the key file missing means the door does not exist.
CONSOLE_FROM = os.environ.get('CONSOLE_FROM', '10.20.20.20')
CONSOLE_KEYFILE = os.path.join(DATA, 'console.key')

API_HOST = '10.20.20.20'                       # the only host allowed to reach 5432
DMZ = ipaddress.ip_network('10.20.10.0/24')
DATA_NET = ipaddress.ip_network('10.20.30.0/24')

# thresholds - written out so the report can quote them
STUFF_PER_ACCOUNT = 5        # R4: failed logins on ONE account ...
STUFF_PER_IP = 5             # R4: ... or distinct accounts tried from ONE address
STUFF_WINDOW = 300           #     within 5 minutes
CROSS_USER_BURST = 3         # R6: escalate after N denials by one actor
CROSS_USER_WINDOW = 300
R1_WINDOW = 60               # R1: DB auth failure within 60 s of a DMZ->DATA attempt
DEDUP = 300                  # same rule + same key within 5 min = one incident, counted

LEVEL = {'info': 0, 'low': 1, 'medium': 2, 'high': 3, 'critical': 4}

os.makedirs(DATA, exist_ok=True)
lock = threading.Lock()
events = deque(maxlen=500)
incidents = deque(maxlen=200)
open_incidents = {}            # (rule, key) -> incident dict, for dedup
windows = defaultdict(deque)   # (name, key) -> deque[(ts, value)]
stats = {'started': time.time(), 'syslog': 0, 'eve': 0, 'bad': 0, 'fw1': 0}
# FW1 (OPNsense) ships its packet-filter log here.
FW1_HOST = '10.20.0.1'
FW1_WAN_IF = os.environ.get('FW1_WAN_IF', 'em1')
LAB_NET = ipaddress.ip_network('10.20.0.0/16')

SCAN_PORTS = 15              # R2 fallback: distinct destination ports from ONE source ...
SCAN_WINDOW = 10             #     within 10 s (used when no scan signature fired)
PUPPET_JOINS = 3             # R7: distinct accounts joining competitions from ONE address ...
PUPPET_WINDOW = 600          #     within 10 minutes
R7_KINDS = {'order.after_close', 'order.flood', 'abuse.wash_trade', 'abuse.sock_puppet'}
LAB_SIDS = {1000101: 'R3', 1000102: 'R1', 1000103: 'R2',
            1000104: 'R8', 1000105: 'R8'}                    # monitoring/plutus.rules
# R8: the servers. None of them has a reason to START a connection outside the lab.
SERVER_NETS = [ipaddress.ip_network(n) for n in ('10.20.10.10/32', '10.20.20.0/24', '10.20.30.0/24')]

RULES = {
    'R1': 'DMZ->DATA attempt, then DB auth failure',
    'R2': 'Port scan',
    'R3': 'Direct 5432 from outside APP',
    'R4': 'Credential stuffing',
    'R5': 'Dormant account active',
    'R6': 'Cross-user resource request',
    'R7': 'Leaderboard abuse',
    'R8': 'Server tried to reach outside',
    'R9': 'Sign-in from a new place',
}
SYSLOG_SEV = {0: 'critical', 1: 'critical', 2: 'critical', 3: 'high',
              4: 'medium', 5: 'low', 6: 'info', 7: 'info'}
_seq = [0]

def now():
    return time.time()

def append_jsonl(name, obj):
    """Durable trail for the report. A disk error must never stop detection."""
    try:
        with open(os.path.join(DATA, name), 'a', encoding='utf-8') as f:
            f.write(json.dumps(obj, default=str) + '\n')
    except OSError as e:
        print(f'[mon] write {name} failed: {e}', flush=True)

def in_net(ip, net):
    try:
        return ipaddress.ip_address(ip) in net
    except (ValueError, TypeError):
        return False

def is_noise(ip):
    """Broadcast, multicast and link-local destinations: not an attempt to leave."""
    try:
        a = ipaddress.ip_address(ip)
        return a.is_multicast or a.is_link_local or a == ipaddress.ip_address('255.255.255.255')
    except (ValueError, TypeError):
        return True

def window(name, key, ts, value, span):
    """Add (ts, value) to a rolling window; return the values still inside it."""
    w = windows[(name, key)]
    w.append((ts, value))
    while w and w[0][0] < ts - span:
        w.popleft()
    return [v for _, v in w]

def peek(name, key, ts, span):
    """Values in a window without adding one (for 'A then B' rules)."""
    w = windows.get((name, key)) or ()
    return [v for t, v in w if t >= ts - span]

def new_event(source, kind, severity='info', user=None, ip=None, subject=None,
              fields=None, summary='', ts=None):
    """One normalised event, whatever it came from (app syslog or Suricata)."""
    _seq[0] += 1
    # ts = when the SENSOR saw it (Suricata / the app's own syslog timestamp); received = when mon-01
    # got it.
    ev = {'id': f'E{_seq[0]}', 'ts': ts or now(), 'received': now(), 'source': source, 'kind': kind,
          'severity': severity, 'user': user, 'ip': ip, 'subject': subject,
          'fields': fields or {}, 'summary': summary or kind}
    events.appendleft(ev)
    append_jsonl('events.jsonl', ev)
    return ev

BURST_GAP = 60      # s: evidence older than this before the next event is a different episode

def episode(evs):
    """The events of the CURRENT episode: walk back from the newest while the gap
    to the next one stays under BURST_GAP. A rolling window (R4: 5 min per IP) can
    still hold unrelated older events - testing once measured a 267 s "detection"
    because a user's typos 4 minutes earlier shared the attacker's address."""
    ordered = sorted(evs, key=lambda e: e['ts'])
    if not ordered:
        return ordered
    keep = [ordered[-1]]
    for e in reversed(ordered[:-1]):
        if keep[-1]['ts'] - e['ts'] > BURST_GAP:
            break
        keep.append(e)
    return keep

def raise_incident(rule, key, title, severity, evs, extra=None):
    """Open an incident - or, within DEDUP of the last one for the same rule
    and key, count into it. Few meaningful alerts beat a wall of repeats.
    extra: rule-specific fields carried to the responder (R7 wash: the partner)."""
    ts = now()
    inc = open_incidents.get((rule, key))
    if inc and ts - inc['last'] < DEDUP:
        inc['count'] += 1
        inc['last'] = ts
        inc['events'] = (inc['events'] + [e['id'] for e in evs])[-20:]
        inc['evidence'] = (inc['evidence'] + [e['summary'] for e in evs])[-8:]
        return inc
    inc = {'id': f'INC-{int(ts * 1000)}-{rule}', 'rule': rule, 'rule_name': RULES[rule],
           'key': key, 'title': title, 'severity': severity,
           'first': ts, 'last': ts, 'count': 1,
           # MTTC: the earliest evidence OF THIS EPISODE, as the sensor saw it
           # and as mon-01 got it; t_window_first keeps the oldest event in the window.
           't_first_event': min((e['ts'] for e in episode(evs)), default=ts),
           't_first_received': min((e.get('received', e['ts']) for e in episode(evs)), default=ts),
           't_window_first': min((e['ts'] for e in evs), default=ts),
           'sources': sorted({e['source'] for e in evs}),
           'events': [e['id'] for e in evs][-20:],
           'evidence': [e['summary'] for e in evs][-8:]}
    inc.update(extra or {})
    open_incidents[(rule, key)] = inc
    incidents.appendleft(inc)
    append_jsonl('incidents.jsonl', inc)
    print(f'[mon] INCIDENT {rule} {severity:<8} {title}', flush=True)
    return inc

# ---------------------------------------------------------------- app rules
USER_ID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)
USER_REF = re.compile(r'user[:/=]([0-9A-Za-z-]{6,})')

def on_app(ev):
    k, f, ts, ip = ev['kind'], ev['fields'], ev['ts'], ev['ip']
    subj = ev['subject'] or ''

    # R4 - credential stuffing. Three ways in: the app's own per-IP verdict,
    # the app's IP block, and the correlator's own counting per account.
    if k == 'auth.credential_stuffing':
        raise_incident('R4', f'ip:{ip}', f'Credential stuffing from {ip} '
                       f'({f.get("distinct_accounts", "?")} accounts)', 'high', [ev])
    elif k == 'auth.login_failed':
        if subj.startswith('ip:'):
            raise_incident('R4', subj, f'Login brute force: app blocked {subj[3:]}', 'high', [ev])
        else:
            per_acct = window('fail_acct', subj, ts, ev, STUFF_WINDOW)
            if len(per_acct) >= STUFF_PER_ACCOUNT:
                raise_incident('R4', f'acct:{subj}', f'{len(per_acct)} failed logins on '
                               f'{subj} in {STUFF_WINDOW // 60} min', 'high', per_acct[-5:])
            if ip:
                per_ip = window('fail_ip', ip, ts, ev, STUFF_WINDOW)
                accts = {e['subject'] for e in per_ip}
                if len(accts) >= STUFF_PER_IP:
                    raise_incident('R4', f'ip:{ip}', f'{ip} tried {len(accts)} different '
                                   f'accounts in {STUFF_WINDOW // 60} min', 'high', per_ip[-5:])

    # R5 - dormant account active. The app holds the baseline (last activity
    # in Postgres) and says so; the correlator turns it into an incident.
    elif k == 'auth.dormant_reactivated':
        raise_incident('R5', f'user:{ev["user"]}', f'Dormant account {subj} active again '
                       f'after {f.get("days_dormant", "?")} days', 'high', [ev])

    # R9 - sign-in from a new place stolen-but-valid credentials).
    elif k == 'auth.new_source':
        elsewhere = str(f.get('active_elsewhere', '0')) not in ('0', '')
        raise_incident('R9', f'user:{ev["user"]}', f'{subj} signed in from a new place ({ip})'
                       + (' while also in use elsewhere' if elsewhere else '')
                       + (f'; usual: {f["known_ips"]}' if f.get('known_ips') else ''),
                       'high' if ev['severity'] in ('high', 'critical') else 'medium', [ev])

    # R6 - cross-user resource request (the IDOR tripwire in lib/scope.js).
    elif k == 'authz.denied':
        actor = ev['user'] or ip or 'anonymous'
        m = USER_REF.search(subj)
        # Another user's object: a user id that isn't the actor's (ws:user:<id>),
        # or a route the app itself labels cross-user (positions:<username>).
        cross = ((m and m.group(1) != str(ev['user'])) or subj.startswith('positions:')
                 or 'cross-user' in str(f.get('note', '')))
        if cross:
            raise_incident('R6', f'actor:{actor}', f'{actor} requested another user\'s '
                           f'resource ({subj})', 'high', [ev])
        burst = window('deny', actor, ts, ev, CROSS_USER_WINDOW)
        if len(burst) >= CROSS_USER_BURST:
            raise_incident('R6', f'actor:{actor}', f'{len(burst)} authorization denials by '
                           f'{actor} in {CROSS_USER_WINDOW // 60} min', 'high', burst[-5:])

    # R7 - leaderboard abuse: the competition sensor's own verdicts, plus the sock-puppet signal the
    # app declares but does not emit - many accounts joining from one address - which the correlator
    # derives itself.
    elif k in R7_KINDS:
        # Wash trading takes two accounts: the app names the partner, so the
        # responder can contain the PAIR (otherwise only one side gets suspended).
        partner = f.get('partnerUser', '')
        extra = {'partner': partner} if k == 'abuse.wash_trade' and USER_ID.match(partner) else None
        raise_incident('R7', f'{k}:{ev["user"]}', f'{k} by {ev["user"]} ({subj})'
                       + (f' with {partner}' if extra else ''),
                       ev['severity'] if ev['severity'] in ('high', 'critical') else 'medium', [ev], extra)
    elif k == 'competition.join' and ip:
        joins = window('join_ip', ip, ts, ev, PUPPET_WINDOW)
        users = {e['user'] for e in joins}
        if len(users) >= PUPPET_JOINS:
            raise_incident('R7', f'puppet:{ip}', f'Sock-puppet signal: {len(users)} accounts '
                           f'joined competitions from {ip}', 'medium', joins[-5:])

    # R1, second half - a Postgres auth failure shortly after a DMZ->DATA attempt.
    elif k == 'db.auth_failed':
        window('db_fail', 'all', ts, ev, R1_WINDOW * 2)   # for an attempt that arrives late
        before = [d for d in peek('dmz_data', 'all', ts, R1_WINDOW) if d['ts'] <= ts]
        if before:
            raise_incident('R1', 'db-01', f'DB auth failure {int(ts - before[-1]["ts"])} s after '
                           f'a DMZ->DATA attempt from {before[-1]["ip"]}', 'critical',
                           before[-3:] + [ev])

# ------------------------------------------------------------ network rules
def on_eve(rec):
    """One Suricata EVE-JSON record. Alerts become events; flows only feed the
    windows (there are far too many to list), unless they trip a rule."""
    et = rec.get('event_type')
    if et not in ('alert', 'flow', 'drop'):
        return
    stats['eve'] += 1
    stats['last_eve'] = now()
    src, dst = rec.get('src_ip'), rec.get('dest_ip')
    dport, proto = rec.get('dest_port'), rec.get('proto', '')
    # Use when the packet was SEEN, not when its line reached us: Suricata
    # writes EVE with a lag, so arrival order can trail the app's syslog.
    try:
        ts = datetime.fromisoformat(rec['timestamp']).timestamp()
    except (KeyError, TypeError, ValueError):
        ts = now()
    alert = rec.get('alert') or {}
    sig, sid = alert.get('signature', ''), alert.get('signature_id')
    sev = {1: 'high', 2: 'medium', 3: 'low'}.get(alert.get('severity'), 'info')
    desc = f'{src} -> {dst}:{dport}/{proto}' + (f'  "{sig}"' if sig else f'  ({et})')

    def ev():
        if '_ev' not in rec:
            rec['_ev'] = new_event('net', f'suricata.{et}', sev, ip=src, ts=ts,
                                   subject=f'{dst}:{dport}', summary=desc,
                                   fields={'sid': sid, 'signature': sig, 'proto': proto})
        return rec['_ev']

    if et == 'alert':
        ev()
    lab = LAB_SIDS.get(sid)

    def hit(rule, key, title, severity):
        # Suricata writes a FLOW record only when a connection times out - minutes after the packets.
        if et == 'flow':
            inc = open_incidents.get((rule, key))
            if inc and now() - inc['last'] < DEDUP:
                return
        raise_incident(rule, key, title, severity, [ev()])

    # R3 - anything toward Postgres that is not api-01. R1 on R1 drops it; the
    # SPAN still sees the attempt, which is the whole point of mirroring.
    if lab == 'R3' or (dport == 5432 and in_net(dst, DATA_NET) and src != API_HOST):
        hit('R3', f'src:{src}', f'Direct Postgres attempt from {src} '
            f'(only {API_HOST} may reach 5432)', 'high')

    # R1, first half - remember DMZ->DATA attempts for the DB-auth follow-up.
    # Both orders of ARRIVAL are checked; the rule itself is about time seen.
    if lab == 'R1' or (in_net(src, DMZ) and in_net(dst, DATA_NET)):
        # Flow records are remembered for R1 but not listed as events (a scan
        # produces hundreds); alerts are listed as usual.
        seen = ev() if et != 'flow' else {'id': '-', 'ts': ts, 'ip': src, 'source': 'net',
                                          'summary': desc}
        window('dmz_data', 'all', ts, seen, R1_WINDOW * 2)
        after = [d for d in peek('db_fail', 'all', now(), R1_WINDOW * 2)
                 if ts <= d['ts'] <= ts + R1_WINDOW]
        if after:
            raise_incident('R1', 'db-01', f'DB auth failure {int(after[0]["ts"] - ts)} s after '
                           f'a DMZ->DATA attempt from {src}', 'critical', [seen, after[0]])

    # R8 - a server started a connection to somewhere outside the lab.
    if lab == 'R8' or (et == 'flow' and src and dst and any(in_net(src, n) for n in SERVER_NETS)
                       and not in_net(dst, LAB_NET) and not is_noise(dst)):
        hit('R8', f'src:{src}', f'{src} tried to reach {dst}:{dport}/{proto} outside the lab '
            f'(servers have no reason to) - possible compromise', 'high')

    # R2 - port scan: a scan signature, or many ports from one source quickly.
    scanny = (lab == 'R2' or 'SCAN' in sig.upper()
              or 'scan' in alert.get('category', '').lower())
    if scanny:
        hit('R2', f'src:{src}', f'Port scan from {src} ({sig or "signature"})', 'medium')
    elif dport is not None and src:
        ports = window('ports', src, ts, (dst, dport), SCAN_WINDOW)
        distinct = {p for _, p in ports}
        if len(distinct) >= SCAN_PORTS:
            hit('R2', f'src:{src}', f'Port scan from {src}: {len(distinct)} ports '
                f'in {SCAN_WINDOW} s', 'medium')

# ------------------------------------------------------------------ inputs
# RFC 5424 as lib/siem.js frames it:
# <PRI>1 TS HOST APP PROCID MSGID [plutus@47110 k="v"...] MSG
SD_BLOCK = r'(?:\[(?:[^\]"\\]|\\.|"(?:[^"\\]|\\.)*")*\])+'
RFC5424 = re.compile(r'^<(\d{1,3})>1 (\S+) (\S+) (\S+) (\S+) (\S+) (-|' + SD_BLOCK + r')\s?(.*)$', re.S)
SD_PARAM = re.compile(r'([\w.-]+)="((?:[^"\\]|\\.)*)"')
BSD = re.compile(r'^<(\d{1,3})>(.*)$', re.S)
DB_FAIL = re.compile(r'password authentication failed for user "([^"]+)"|no pg_hba\.conf entry', re.I)

def parse_syslog(raw, peer):
    """Return (kind, severity, fields, host, app, msg). Never raises."""
    m = RFC5424.match(raw)
    if m:
        pri, _ts, host, app, _pid, msgid, sd, msg = m.groups()
        fields = {k: re.sub(r'\\(.)', r'\1', v) for k, v in SD_PARAM.findall(sd)} if sd != '-' else {}
        return msgid, SYSLOG_SEV[int(pri) % 8], fields, host, app, msg.strip()
    m = BSD.match(raw)
    pri, msg = (int(m.group(1)), m.group(2)) if m else (14, raw)
    return 'syslog.raw', SYSLOG_SEV[pri % 8], {}, peer, '-', msg.strip()

# Matches both shapes OPNsense sends: BSD "filterlog[123]: 69,,,..." and RFC 5424
# "filterlog 6330 - [meta sequenceId="1"] 69,,,...". The CSV itself has no spaces.
FILTERLOG = re.compile(r'filterlog\b.*?\s(\d+,\S*)\s*$', re.S)

def on_fw1(csv, ts):
    """One OPNsense filterlog line (CSV). Blocked inbound WAN packets from outside
    feed an R2 port-scan window; nothing else from FW1 is listed (a scan is
    thousands of lines). Layout (IPv4): 3 rule label, 4 iface, 6 action, 7 dir,
    8 ipver, 16 proto name, 18 src, 19 dst, 20 sport, 21 dport."""
    p = csv.strip().split(',')
    if len(p) < 20 or p[8] != '4':
        return
    stats['fw1'] += 1
    iface, action, direction, proto, src, dst = p[4], p[6], p[7], p[16], p[18], p[19]
    if action != 'block' or direction != 'in' or iface != FW1_WAN_IF:
        return
    try:
        if ipaddress.ip_address(src) in LAB_NET:
            return
    except ValueError:
        return
    dport = p[21] if proto in ('tcp', 'udp') and len(p) > 21 else proto
    item = {'id': '-', 'ts': ts, 'received': now(), 'source': 'fw1', 'ip': src, 'port': (dst, dport),
            'summary': f'FW1 blocked {src} -> {dst}:{dport}/{proto}'}
    ports = window('fw1_ports', src, ts, item, SCAN_WINDOW)
    distinct = {e['port'] for e in ports}
    if len(distinct) >= SCAN_PORTS:
        inc = open_incidents.get(('R2', f'src:{src}'))
        if inc and now() - inc['last'] < BURST_GAP:
            inc['last'] = now()           # same scan still going: keep it open, do not count per packet
            return
        if inc:
            # A NEW burst after a quiet gap is a new episode, even inside DEDUP: an attacker who returns
            # minutes after being unblocked must be contained again (the old 5-minute dedup
            # swallowing exactly that).
            open_incidents.pop(('R2', f'src:{src}'), None)
        raise_incident('R2', f'src:{src}', f'Port scan from {src} blocked at FW1: {len(distinct)} ports '
                       f'in {SCAN_WINDOW} s', 'medium', ports[-8:])

def on_syslog(raw, peer):
    stats['syslog'] += 1
    fl = FILTERLOG.search(raw)
    if fl and peer == FW1_HOST:
        stats['last_fw1'] = now()
        m = RFC5424.match(raw)
        ts = now()
        if m and m.group(2) not in (None, '-'):
            try:
                ts = datetime.fromisoformat(m.group(2).replace('Z', '+00:00')).timestamp()
            except ValueError:
                pass
        return on_fw1(fl.group(1), ts)
    kind, sev, f, host, app, msg = parse_syslog(raw, peer)
    stats['last_app' if app == 'plutus-api' else 'last_syslog'] = now()
    # Postgres auth failures arrive as plain text from db-01 (if it ships its
    # log) - name them so R1 can use them.
    dbm = DB_FAIL.search(msg)
    if dbm:
        kind, sev, f = 'db.auth_failed', 'high', {'db_user': dbm.group(1) or '?'}
    if kind == '-' or not kind:
        kind = 'syslog.raw'
    user = f.pop('user', None)
    ip = f.pop('ip', None) or (peer if kind.startswith('db.') else None)
    subject = f.pop('subject', None)
    f.pop('session', None)
    summary = f'{kind} {subject or ""} {("user " + user) if user else ""} {("from " + ip) if ip else ""}'
    # The app's own RFC 5424 timestamp is the sensor time; fall back to receipt.
    sensor_ts = None
    m = RFC5424.match(raw)
    if m and m.group(2) not in (None, '-'):
        try:
            sensor_ts = datetime.fromisoformat(m.group(2).replace('Z', '+00:00')).timestamp()
        except ValueError:
            sensor_ts = None
    ev = new_event('app' if app == 'plutus-api' else host, kind, sev, user=user, ip=ip,
                   subject=subject, fields=f, summary=' '.join(summary.split()), ts=sensor_ts)
    on_app(ev)

def syslog_loop():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('0.0.0.0', SYSLOG_PORT))
    print(f'[mon] syslog listening on udp/{SYSLOG_PORT}', flush=True)
    while True:
        data, (peer, _) = s.recvfrom(65535)
        try:
            with lock:
                on_syslog(data.decode('utf-8', 'replace'), peer)
        except Exception as e:          # one bad datagram must not kill the feed
            stats['bad'] += 1
            print(f'[mon] bad syslog from {peer}: {e}', flush=True)

def eve_loop():
    """Tail Suricata's EVE file. Waits for it to appear; follows rotation."""
    f, ino = None, None
    # A file that already exists at startup is history: start at its end.
    # One that appears later (Suricata started after us) is read from the top.
    skip_history = os.path.exists(EVE)
    while True:
        try:
            st = os.stat(EVE)
            if f is None or st.st_ino != ino or st.st_size < f.tell():
                if f:
                    f.close()
                f, ino = open(EVE, 'r', encoding='utf-8', errors='replace'), st.st_ino
                if skip_history:
                    f.seek(0, os.SEEK_END)
                    skip_history = False
                print(f'[mon] tailing {EVE}', flush=True)
            pos = f.tell()
            line = f.readline()
            if not line or not line.endswith('\n'):
                f.seek(pos)                 # nothing new, or Suricata mid-write
                time.sleep(0.5)
                continue
            rec = json.loads(line)
            with lock:
                on_eve(rec)
        except FileNotFoundError:
            time.sleep(1)
        except (ValueError, KeyError) as e:
            stats['bad'] += 1
        except Exception as e:
            print(f'[mon] eve error: {e}', flush=True)
            time.sleep(2)

# ------------------------------------------------------------- status page
def esc(s):
    return (str(s).replace('&', '&amp;').replace('<', '&lt;')
            .replace('>', '&gt;').replace('"', '&quot;'))

def hhmmss(ts):
    return time.strftime('%H:%M:%S', time.localtime(ts))

def page():
    with lock:
        incs, evs, st = list(incidents)[:50], list(events)[:60], dict(stats)
    rows = ''.join(
        f'<tr class="{esc(i["severity"])}"><td>{hhmmss(i["first"])}</td><td>{hhmmss(i["last"])}</td>'
        f'<td><b>{esc(i["rule"])}</b> {esc(i["rule_name"])}</td><td>{esc(i["severity"])}</td>'
        f'<td>{esc(i["title"])}<div class="ev">{"<br>".join(esc(x) for x in i["evidence"][-3:])}</div></td>'
        f'<td>{esc(", ".join(i["sources"]))}</td><td>{i["count"]}</td></tr>' for i in incs) \
        or '<tr><td colspan="7">No incidents.</td></tr>'
    erows = ''.join(
        f'<tr><td>{hhmmss(e["ts"])}</td><td>{esc(e["source"])}</td><td>{esc(e["severity"])}</td>'
        f'<td>{esc(e["summary"])}</td></tr>' for e in evs) or '<tr><td colspan="4">No events yet.</td></tr>'
    up = int(now() - st['started'])
    return f'''<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="5">
<title>Plutus SOC</title><style>
body{{font:14px system-ui,sans-serif;margin:16px;background:#0f1419;color:#e6e6e6}}
h1{{font-size:20px;margin:0 0 4px}} .meta{{color:#9aa4ad;margin-bottom:16px}}
table{{border-collapse:collapse;width:100%;margin-bottom:24px}} th,td{{padding:6px 8px;border-bottom:1px solid #2a323a;text-align:left;vertical-align:top}}
th{{color:#9aa4ad;font-weight:600}} .ev{{color:#9aa4ad;font-size:12px;margin-top:4px}}
tr.critical td:first-child{{border-left:4px solid #e5484d}} tr.high td:first-child{{border-left:4px solid #f76b15}}
tr.medium td:first-child{{border-left:4px solid #ffc53d}} tr.low td:first-child{{border-left:4px solid #3e63dd}}
</style></head><body>
<h1>Plutus SOC - mon-01</h1>
<div class="meta">up {up // 3600}h{up % 3600 // 60:02d}m &middot; syslog {st["syslog"]} &middot; suricata {st["eve"]}
 &middot; unparsed {st["bad"]} &middot; incidents {len(incidents)} &middot; refreshes every 5 s</div>
<h2>Incidents</h2><table><tr><th>First</th><th>Last</th><th>Rule</th><th>Severity</th><th>What</th><th>Sources</th><th>Count</th></tr>{rows}</table>
<h2>Recent events</h2><table><tr><th>Time</th><th>Source</th><th>Severity</th><th>Event</th></tr>{erows}</table>
</body></html>'''

class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype):
        b = body.encode('utf-8')
        # The lab's data path loses most full-size segments (~50-80 KB/s, hundreds of
        # Retransmits per MB - GNS3 VM networking), so big JSON goes gzipped.
        gz = len(b) > 2048 and 'gzip' in self.headers.get('accept-encoding', '')
        if gz:
            b = gzip.compress(b, compresslevel=6)
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        if gz:
            self.send_header('Content-Encoding', 'gzip')
            self.send_header('Vary', 'Accept-Encoding')
        self.send_header('Content-Length', str(len(b)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(b)

    def _console_ok(self):
        """api-01 + console key, constant-time. False -> caller answers 404 (no such door)."""
        try:
            with open(CONSOLE_KEYFILE) as f:
                key = f.read().strip()
        except OSError:
            return False
        got = self.headers.get('x-console-key', '')
        ok = bool(key) and self.client_address[0] == CONSOLE_FROM and hmac.compare_digest(got.encode(), key.encode())
        if not ok:
            print(f'[mon] console endpoint refused: peer {self.client_address[0]} {self.command} {self.path}', flush=True)
        return ok

    def do_POST(self):
        path = self.path.split('?')[0]
        if path != '/api/responder/command' or not self._console_ok():
            return self._send(404, '{"error":"not found"}', 'application/json')
        try:
            n = int(self.headers.get('Content-Length') or 0)
            if n > 4096:
                raise ValueError('body too large')
            b = json.loads(self.rfile.read(n) or b'{}')
            import responder                     # same directory; holds the queue + validation
            cid = responder.enqueue(b.get('op'), b.get('admin_id'), b.get('admin_name'), b.get('admin_email'),
                                    b.get('reason'), incident=b.get('incident'), ip=b.get('ip'))
        except (ValueError, TypeError) as e:
            return self._send(400, json.dumps({'error': str(e)}), 'application/json')
        r = responder.wait_result(cid, timeout=20)  # web-01 gives /api/ 30 s; a VyOS commit takes ~11 s
        if r is None:
            return self._send(202, json.dumps({'status': 'queued', 'command_id': cid}), 'application/json')
        self._send(200, json.dumps({'status': 'done', 'command_id': cid, 'outcome': r.get('outcome'),
                                    'error': r.get('error')}), 'application/json')

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/api/responder':
            if not self._console_ok():
                return self._send(404, '{"error":"not found"}', 'application/json')
            import responder
            return self._send(200, json.dumps(responder.console_view(), default=str), 'application/json')
        if path == '/api/soc':                    # The SOC page's live feed, same door as above
            t0 = time.time()
            if not self._console_ok():
                return self._send(404, '{"error":"not found"}', 'application/json')
            t1 = time.time()
            v = soc_view()
            t2 = time.time()
            body = json.dumps(v, default=str)
            t3 = time.time()
            self._send(200, body, 'application/json')
            t4 = time.time()
            if t4 - t0 > 0.3:
                print(f'[mon] slow /api/soc: door {t1-t0:.3f}s view {t2-t1:.3f}s json {t3-t2:.3f}s send {t4-t3:.3f}s', flush=True)
            return
        if path == '/':
            return self._send(200, page(), 'text/html; charset=utf-8')
        with lock:
            data = {'/api/incidents': lambda: list(incidents),
                    '/api/events': lambda: list(events)[:200],
                    '/health': lambda: {'ok': True, **stats, 'incidents': len(incidents)}}.get(path)
            body = json.dumps(data(), default=str) if data else None
        if body is None:
            return self._send(404, '{"error":"not found"}', 'application/json')
        self._send(200, body, 'application/json')

    def log_message(self, *a):
        pass                            # the page refreshes every 5 s; keep stdout for incidents

# ------------------------------------------------- SOC page feed
# R1's own interface counters and link state, polled read-only through R1's API (the responder's
# key - same door, a read op).
NET_EVERY = 5
NET_IFACES = [('eth1.10', 'DMZ'), ('eth1.20', 'APP'), ('eth1.30', 'DATA'), ('eth1.40', 'MGMT'), ('eth0', 'WAN (to FW1)')]
LATENCY_FILE = os.path.join(DATA, 'exchange-latency.json')   # written by the GNS3 VM's probe
net = {'t': None, 'error': None, 'ifaces': {}, 'events': deque(maxlen=20)}

def _table(text):
    """Rows of a VyOS 'show' table, split on runs of 2+ spaces."""
    rows = []
    for line in str(text).splitlines():
        if not line.strip() or line.startswith('-') or line.startswith('Codes') or line.startswith('Interface'):
            continue
        rows.append(re.split(r'\s{2,}', line.strip()))
    return rows

def net_loop():
    # The import lives INSIDE the loop's try: after a lab restart it can fail while R1 is still
    # booting, and outside the try that would kill this thread for good (the traffic panel then
    # stays on "state unknown" until a redeploy).
    prev = {}
    while True:
        t0 = time.time()
        try:
            import responder                      # same directory; holds the R1 API client + key path
            api = responder.R1Api()
            counters = _table(api._post('/show', {'op': 'show', 'path': ['interfaces', 'counters']}))
            states = _table(api._post('/show', {'op': 'show', 'path': ['interfaces']}))
            state = {}
            for r in states:                       # rows: name, ip, mac, vrf, mtu, S/L, descr - find the S/L cell
                for cell in r:
                    if re.fullmatch(r'[uDA]/[uD]', cell):
                        state[r[0]] = cell
            cur = {}
            for r in counters:
                if r[0] in dict(NET_IFACES) and len(r) >= 5 and r[0] not in cur:
                    cur[r[0]] = (int(r[2]), int(r[4]))          # rx bytes, tx bytes
            with lock:
                for name, label in NET_IFACES:
                    e = net['ifaces'].setdefault(name, {'label': label, 'hist': deque(maxlen=60)})
                    if name in cur and name in prev:
                        dt = max(t0 - prev[name][2], 0.5)
                        rx = max(0, cur[name][0] - prev[name][0]) / dt
                        tx = max(0, cur[name][1] - prev[name][1]) / dt
                        e.update(rx_bps=round(rx * 8), tx_bps=round(tx * 8))
                        e['hist'].append([round(t0, 1), round(rx * 8), round(tx * 8)])
                    st = state.get(name, '?')
                    old = e.get('state')
                    # link-state history for the SOC page: one entry per change, seen at
                    # this poll (so +-NET_EVERY s). '?' = R1 did not report it - not a change.
                    if old and old != '?' and st != '?' and st != old:
                        ev = {'t': round(t0, 1), 'iface': name, 'label': label, 'state': st,
                              'up': st == 'u/u', 'was': old}
                        if st == 'u/u' and e.get('down_since'):
                            ev['down_for'] = round(t0 - e['down_since'], 1)
                            e['down_since'] = None
                        elif st != 'u/u' and old == 'u/u':
                            e['down_since'] = t0
                        net['events'].appendleft(ev)
                        print(f"[mon] link {name} ({label}) {old} -> {st}", flush=True)
                        try:                      # durable copy for the write-up; page reads memory
                            with open(os.path.join(DATA, 'link-events.jsonl'), 'a', encoding='utf-8') as f:
                                f.write(json.dumps(ev) + '\n')
                        except OSError:
                            pass
                    e['state'] = st
                    e['up'] = st == 'u/u'
                net['t'], net['error'] = round(t0, 3), None
            prev = {k: (v[0], v[1], t0) for k, v in cur.items()}
        except Exception as e:
            with lock:
                net['error'] = str(e)[:200]
        time.sleep(max(1.0, NET_EVERY - (time.time() - t0)))

def soc_view():
    """Everything the SOC page shows, in one document (api-01 streams it)."""
    import responder
    with lock:
        incs = [dict(i) for i in list(incidents)[:30]]
        st = dict(stats)
        ifs = {k: dict(v, hist=list(v['hist'])) for k, v in net['ifaces'].items()}
        nt, nerr = net['t'], net['error']
        nev = list(net['events'])
    for i in incs:
        i.pop('events', None)
        i['evidence'] = (i.get('evidence') or [])[-6:]    # the page shows the last 6
    try:
        with open(LATENCY_FILE) as f:
            lat = json.load(f)
    except (OSError, ValueError):
        lat = None
    t = now()
    sensors = [{'name': n, 'last': st.get(k), 'ok': bool(st.get(k)) and t - st.get(k) < w}
               for n, k, w in (('Suricata', 'last_eve', 120), ('App log', 'last_app', 600),
                               ('FW1 log', 'last_fw1', 600), ('DB log', 'last_syslog', 3600))]
    return {'now': round(t, 3), 'sensors': sensors, 'started': st.get('started'),
            'counts': {k: st.get(k) for k in ('syslog', 'eve', 'fw1', 'bad')},
            'incidents': incs, 'responder': responder.console_view(),
            'net': {'t': nt, 'error': nerr, 'every_s': NET_EVERY, 'events': nev, 'ifaces': [dict(ifs.get(n, {}), name=n, label=l) for n, l in NET_IFACES]},
            'latency': lat}

def reload_history():
    """Put earlier incidents back on the page after a restart (mon-01 has no
    volume for code, so redeploys restart the correlator). They are display
    history only: not re-opened for dedup, so new activity is a new incident."""
    path = os.path.join(DATA, 'incidents.jsonl')
    try:
        with open(path, encoding='utf-8') as f:
            rows = [json.loads(line) for line in f if line.strip()][-incidents.maxlen:]
    except (OSError, ValueError):
        return
    for inc in rows:
        inc['title'] = inc['title'] + '  [before restart]'
        incidents.appendleft(inc)
    if rows:
        print(f'[mon] reloaded {len(rows)} earlier incident(s)', flush=True)

def main():
    reload_history()
    for target in (syslog_loop, eve_loop, net_loop):
        threading.Thread(target=target, daemon=True).start()
    print(f'[mon] status page on http://0.0.0.0:{HTTP_PORT}/', flush=True)
    ThreadingHTTPServer(('0.0.0.0', HTTP_PORT), Handler).serve_forever()

if __name__ == '__main__':
    main()
