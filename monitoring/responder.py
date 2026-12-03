#!/usr/bin/env python3
"""
Plutus responder. Runs on mon-01 next to the correlator.

Reads incidents, decides the containment for each rule, and carries it out only
when the rule's mode is 'auto' ('approve' waits for an admin, 'dry-run' just logs).
Blocks go to the router (R1 BLOCKLIST) for lab addresses and to the firewall
(FW1) for outside ones; account actions go to the app's /internal/contain.
Every action is read back before it counts as contained.
"""

import fcntl, hashlib, http.client, ipaddress, json, os, re, ssl, sys, time, urllib.parse, urllib.request

DATA = os.environ.get('MON_DATA', '/var/lib/plutus-mon')
LOG = os.path.join(DATA, 'responder.jsonl')
STATE = os.path.join(DATA, 'responder-blocks.json')
MODES_FILE = os.path.join(DATA, 'responder-modes.json')
KEYFILE = os.path.join(DATA, 'r1-api.key')
PINFILE = os.path.join(DATA, 'r1-tls.sha256')
API = 'http://127.0.0.1:8080/api/incidents'
R1 = '10.20.40.1'
GROUP = ['firewall', 'group', 'address-group', 'BLOCKLIST', 'address']
PLACEHOLDER = '192.0.2.1'        # TEST-NET-1: keeps the group non-empty; never a real host
POLL = 0.5          # was 2 s: pickup was the largest MTTC share (1.73 of 3.12 s); polling a local endpoint is cheap
RECONCILE_EVERY = 60
TTL = 3600
LAB = ipaddress.ip_network('10.20.0.0/16')
APP = ('10.20.20.20', 3000)       # api-01 /internal/contain (R1 MGMT-TO-APP rule 40, mon-01 only)
CONTAIN_KEYFILE = os.path.join(DATA, 'contain.key')
APP_ACTIONS = ('block_login_ip', 'release_login_ip', 'harden_account', 'revoke_sessions', 'suspend_entries',
               'lock_account')
# A 15-minute sign-in block on an address also locks out every innocent user behind it (a dorm, an
# office).
R4_FIRST_BLOCK = 120
R4_REPEAT_BLOCK = 900
R4_REPEAT_WINDOW = 3600
FW1 = '10.20.0.1'                 # FW1 LAN address (R1 MGMT-TO-WAN: mon-01 -> FW1:443,
FW1_ALIAS = 'EXT_BLOCKLIST'
FW1_KEYFILE = os.path.join(DATA, 'fw1-api.key')     # "key:secret" of the alias-only API user
FW1_PINFILE = os.path.join(DATA, 'fw1-tls.sha256')
CMDS = os.path.join(DATA, 'responder-commands.jsonl')      # written by the correlator only
STATUS = os.path.join(DATA, 'responder-status.json')        # snapshot the console reads
APPROVE_WINDOW = 24 * 3600     # a waiting decision older than this is stale: re-detect, do not approve
CMD_MAX_AGE = 120              # a console command not picked up within this is dropped, never run late
UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)

ALLOW = [ipaddress.ip_network(n) for n in (
    '10.20.40.0/24',             # MGMT: mon-01, the GNS3 VM (10.20.40.5), R1's management address
    '10.20.10.10/32',            # web-01: ALL user traffic arrives through it
    '10.20.20.20/32',            # api-01: blocking it stops the app itself
    '10.20.30.30/32',            # db-01: blocking it stops the app itself
    '10.20.10.1/32', '10.20.20.1/32', '10.20.30.1/32', '10.20.0.0/30',   # R1 / FW1 own addresses
    '192.0.2.0/24', '127.0.0.0/8')]

# Defaults ship as dry-run on purpose. R7 and R9 are never
# automatic: R9 locks an account, and a real user on a new Wi-Fi trips it too.
DEFAULT_MODE = {'R1': 'dry-run', 'R2': 'dry-run', 'R3': 'dry-run', 'R4': 'dry-run',
                'R5': 'dry-run', 'R6': 'dry-run', 'R7': 'approve', 'R9': 'approve'}

IP_RE = re.compile(r'\b(\d{1,3}(?:\.\d{1,3}){3})\b')

def modes():
    m = dict(DEFAULT_MODE)
    try:
        with open(MODES_FILE) as f:
            m.update({k: v for k, v in json.load(f).items() if v in ('off', 'dry-run', 'approve', 'auto')})
    except (OSError, ValueError):
        pass
    m['R7'] = 'approve'
    if m.get('R9') != 'off':
        m['R9'] = 'approve'      # lock_account only ever after a person said yes
    return m

def allowlisted(ip):
    a = ipaddress.ip_address(ip)
    return any(a in n for n in ALLOW)

# --------------------------------------------------------------- R1 API client
class R1Api:
    def __init__(self):
        with open(KEYFILE) as f:
            self.key = f.read().strip()
        self.ctx = ssl.create_default_context()
        self.ctx.check_hostname = False
        self.ctx.verify_mode = ssl.CERT_NONE   # self-signed: replaced by the pin below

    def _post(self, path, data):
        # A VyOS commit takes 10-20 s on this lab (it reloads the firewall), so /configure gets a long timeout.
        conn = http.client.HTTPSConnection(R1, 443, timeout=90 if path == '/configure' else 15, context=self.ctx)
        conn.connect()
        fp = hashlib.sha256(conn.sock.getpeercert(binary_form=True)).hexdigest()
        try:
            with open(PINFILE) as f:
                pinned = f.read().strip()
            if pinned != fp:
                conn.close()
                raise RuntimeError('R1 certificate changed (pinned %s.., got %s..) - refusing to send the key' % (pinned[:12], fp[:12]))
        except FileNotFoundError:
            with open(PINFILE, 'w') as f:
                f.write(fp)
        body = urllib.parse.urlencode({'data': json.dumps(data), 'key': self.key})
        conn.request('POST', path, body, {'Content-Type': 'application/x-www-form-urlencoded'})
        r = conn.getresponse()
        out = json.loads(r.read() or b'{}')
        conn.close()
        if r.status != 200 or not out.get('success'):
            raise RuntimeError('R1 API %s -> HTTP %d %s' % (path, r.status, out.get('error')))
        return out.get('data')

    def members(self):
        return set(self._post('/retrieve', {'op': 'returnValues', 'path': GROUP}) or []) - {PLACEHOLDER}

    def add(self, ip):
        self._post('/configure', {'op': 'set', 'path': GROUP + [ip]})

    def remove(self, ip):
        self._post('/configure', {'op': 'delete', 'path': GROUP + [ip]})

# ---------------------------------------------------------------------- state
class State:
    """responder-blocks.json, locked so the loop and a CLI call never interleave."""
    def __enter__(self):
        self.fh = open(STATE + '.lock', 'w')
        fcntl.flock(self.fh, fcntl.LOCK_EX)
        try:
            with open(STATE) as f:
                self.blocks = json.load(f)
        except (OSError, ValueError):
            self.blocks = {}
        return self

    def __exit__(self, *exc):
        tmp = STATE + '.tmp'
        with open(tmp, 'w') as f:
            json.dump(self.blocks, f, indent=1, sort_keys=True)
        os.replace(tmp, STATE)
        fcntl.flock(self.fh, fcntl.LOCK_UN)
        self.fh.close()

def write(rec):
    with open(LOG, 'a') as f:
        f.write(json.dumps(rec, sort_keys=True) + '\n')

# ------------------------------------------------- FW1 (OPNsense) API
class Fw1Api:
    """FW1's runtime alias table EXT_BLOCKLIST via the OPNsense API, for sources
    OUTSIDE the lab (they never cross R1). A dedicated API user whose only
    privilege is alias editing; key:secret in fw1-api.key; certificate pinned like R1's.
    alias_util changes the live pf table only - a filter reload refills it from
    config (empty), which reconcile() repairs within 60 s and reports as drift."""
    def __init__(self):
        with open(FW1_KEYFILE) as f:
            k = f.read().strip()
        self.auth = 'Basic ' + __import__('base64').b64encode(k.encode()).decode()
        self.ctx = ssl.create_default_context()
        self.ctx.check_hostname = False
        self.ctx.verify_mode = ssl.CERT_NONE   # self-signed: replaced by the pin below

    def _req(self, method, path, body=None):
        conn = http.client.HTTPSConnection(FW1, 443, timeout=20, context=self.ctx)
        conn.connect()
        fp = hashlib.sha256(conn.sock.getpeercert(binary_form=True)).hexdigest()
        try:
            with open(FW1_PINFILE) as f:
                pinned = f.read().strip()
            if pinned != fp:
                conn.close()
                raise RuntimeError('FW1 certificate changed (pinned %s.., got %s..) - refusing to send the key' % (pinned[:12], fp[:12]))
        except FileNotFoundError:
            with open(FW1_PINFILE, 'w') as f:
                f.write(fp)
        hdr = {'Authorization': self.auth}
        data = None
        if body is not None:
            data = json.dumps(body)
            hdr['Content-Type'] = 'application/json'
        conn.request(method, path, data, hdr)
        r = conn.getresponse()
        raw = r.read()
        conn.close()
        if r.status != 200:
            raise RuntimeError('FW1 API %s -> HTTP %d %s' % (path, r.status, raw[:120]))
        return json.loads(raw or b'{}')

    def members(self):
        out = self._req('GET', '/api/firewall/alias_util/list/' + FW1_ALIAS)
        return {row.get('ip', '').split('/')[0] for row in out.get('rows', [])} - {''}

    def add(self, ip):
        self._req('POST', '/api/firewall/alias_util/add/' + FW1_ALIAS, {'address': ip})

    def remove(self, ip):
        self._req('POST', '/api/firewall/alias_util/delete/' + FW1_ALIAS, {'address': ip})

def point(ip):
    """Where a block for ip lands: inside the lab -> R1 (that traffic never crosses
    FW1); outside -> FW1 (it never crosses R1)."""
    return 'R1' if ipaddress.ip_address(ip) in LAB else 'FW1'

def api_for(at):
    return R1Api() if at == 'R1' else Fw1Api()

def block(ip, ttl=TTL, incident=None, rule='manual'):
    """Add ip to the right blocklist (R1 BLOCKLIST or FW1 EXT_BLOCKLIST), read it
    back, record the wanted expiry. Returns timing dict."""
    if allowlisted(ip):
        raise ValueError('%s is allowlisted - refusing to block it' % ip)
    at = point(ip)
    api = api_for(at)
    t0 = time.time()
    with State() as st:
        prev = st.blocks.get(ip)
        st.blocks[ip] = {'expires': t0 + ttl, 'since': prev['since'] if prev else t0, 'rule': rule,
                         'incident': incident, 'at': at}
    api.add(ip)
    t1 = time.time()
    confirmed = ip in api.members()
    t2 = time.time()
    if not confirmed:
        raise RuntimeError('%s accepted the change but %s is not in its blocklist on read-back' % (at, ip))
    return {'t_action_start': round(t0, 3), 't_action_done': round(t1, 3), 't_confirmed': round(t2, 3),
            'action_s': round(t2 - t0, 3), 'expires': round(t0 + ttl), 'at': at}

def unblock(ip):
    at = point(ip)
    api = api_for(at)
    with State() as st:
        st.blocks.pop(ip, None)
    if ip in api.members():
        api.remove(ip)
    return ip not in api.members()

def reconcile(verbose=False):
    """Make each enforcement point match the wanted blocks: re-add a wanted block
    that went missing, remove ones that expired. Entries nobody here created are
    reported, not touched. FW1 is skipped (and said so once) while it has no API key."""
    now = time.time()
    with State() as st:
        expired = {ip: b.get('at', 'R1') for ip, b in st.blocks.items() if b['expires'] <= now}
        for ip in expired:
            st.blocks.pop(ip)
        wanted_all = {ip: b.get('at', 'R1') for ip, b in st.blocks.items()}
    events = []
    for at in ('R1', 'FW1'):
        if at == 'FW1' and not os.path.exists(FW1_KEYFILE):
            if verbose:
                print('  reconcile: FW1 skipped - no API key yet (%s)' % FW1_KEYFILE)
            continue
        api = api_for(at)
        actual = api.members()
        wanted = {ip for ip, a in wanted_all.items() if a == at}
        gone = {ip for ip, a in expired.items() if a == at}
        for ip in sorted(gone):
            if ip in actual:
                api.remove(ip)
            events.append(('expired at %s' % at, ip))
        for ip in sorted(wanted - actual):
            api.add(ip)
            events.append(('drift: missing on %s, re-added' % at, ip))
        for ip in sorted(actual - wanted - gone):
            events.append(('foreign entry on %s, left alone' % at, ip))
    for what, ip in events:
        write({'t_saw': round(time.time(), 3), 'rule': 'reconcile', 'incident': None, 'target': ip, 'outcome': what,
               'responder_lag_s': 0, 'action': 'reconcile', 'mode': 'auto', 'severity': '-'})
        print('[responder] reconcile: %s %s' % (what, ip), flush=True)
    if verbose and not events:
        print('  reconcile: enforcement points match the wanted blocks (%d)' % len(wanted_all))
    return events

# ------------------------------------------------------------------ decisions
def login_blocks(recs=None, now=None):
    """Sign-in blocks this responder put on the app that have neither run out nor
    been lifted, from responder.jsonl (the app keeps them in memory only)."""
    recs = read_log() if recs is None else recs
    now = time.time() if now is None else now
    out = {}
    for r in recs:
        ip = r.get('target')
        if not ip or not r.get('verified'):
            continue
        if r.get('action') == 'block_login_ip':
            t = float(r.get('t_confirmed') or r.get('t_saw') or 0)
            prev = out.get(ip)
            still = prev and prev['expires'] > t
            out[ip] = {'since': prev['since'] if still else t, 'expires': t + int(r.get('duration_s') or 900),
                       'rule': r.get('rule'), 'incident': r.get('incident')}
        elif r.get('action') == 'release_login_ip':
            out.pop(ip, None)
    return {ip: b for ip, b in out.items() if b['expires'] > now}

def r4_block_seconds(ip, recs=None, now=None):
    """Short first block; the long one only for an address that came back for more
    after an earlier block (within the hour) had run out. A second incident about
    the SAME burst, while the first block still holds, gets the same length again."""
    recs = read_log() if recs is None else recs
    now = time.time() if now is None else now
    secs = R4_FIRST_BLOCK
    for r in recs:
        if r.get('action') != 'block_login_ip' or r.get('target') != ip or not r.get('verified'):
            continue
        t = float(r.get('t_saw') or 0)
        dur = int(r.get('duration_s') or 900)
        if now - t >= R4_REPEAT_WINDOW:
            continue
        secs = max(secs, R4_REPEAT_BLOCK if t + dur <= now else dur)
    return secs

def network_target(inc):
    k = inc.get('key', '')
    if k.startswith('src:'):
        return k[4:]
    m = IP_RE.search(inc.get('title', ''))
    return m.group(1) if m else None

def decide(inc, mode_map):
    rule = inc['rule']
    d = {'incident': inc['id'], 'rule': rule, 'severity': inc.get('severity'),
         'title': inc.get('title'), 'mode': mode_map.get(rule, 'off')}
    if rule in ('R1', 'R2', 'R3'):
        ip = network_target(inc)
        d['target'] = ip
        if not ip:
            d.update(action='none', reason='no attacker address in the incident')
        elif allowlisted(ip):
            d.update(action='none', reason='allowlisted - never blocked')
        else:
            where = 'R1 address-group BLOCKLIST' if point(ip) == 'R1' else 'FW1 alias ' + FW1_ALIAS
            d.update(action='block_ip', enforce_at=where, ttl_s=TTL)
    elif rule == 'R4':
        # Never an account LOCK: that would hand any attacker who knows an email a
        # button to lock its owner out (lib/ratelimit.js). Stop the source; slow the account.
        key = inc.get('key', '')
        if key.startswith('acct:'):
            d.update(action='harden_account', target=key[5:], duration_s=900, enforce_at='app /internal/contain')
        else:
            ip = key.split(':', 1)[-1]
            if allowlisted(ip):
                d.update(action='none', target=ip, reason='allowlisted - never blocked')
            else:
                d.update(action='block_login_ip', target=ip, duration_s=r4_block_seconds(ip),
                         enforce_at='app /internal/contain')
    elif rule in ('R5', 'R6'):
        # R5 user:<id> (dormant account active), R6 actor:<id> (cross-user requests): sign that user out
        # everywhere.
        who = inc.get('key', '').split(':', 1)[-1]
        if UUID_RE.match(who):
            d.update(action='revoke_sessions', target=who, enforce_at='app /internal/contain')
        else:
            d.update(action='none', target=who, reason='not a signed-in user - nothing to revoke')
    elif rule == 'R7':
        who = inc.get('key', '').split(':', 1)[-1]
        if UUID_RE.match(who):
            d.update(action='suspend_entries', target=who, enforce_at='app /internal/contain')
            if UUID_RE.match(str(inc.get('partner') or '')) and inc['partner'] != who:
                d['partner'] = inc['partner']     # wash trading: contain the PAIR 
        else:
            d.update(action='none', target=who, reason='sock-puppet signal names an address, not an account - human review')
    elif rule == 'R9':
        # Sign-in from a new place. After an admin approves: sign out
        # everywhere, revoke API keys, and the password must be reset by an admin.
        who = inc.get('key', '').split(':', 1)[-1]
        if UUID_RE.match(who):
            d.update(action='lock_account', target=who, enforce_at='app /internal/contain')
        else:
            d.update(action='none', target=who, reason='no account id in the incident')
    elif rule == 'R8':
        # Alert only: the connection was already dropped (servers have no egress).
        d.update(action='none', target=network_target(inc), mode='alert only',
                 reason='alert only - the attempt was already dropped; check the server for compromise')
    else:
        d.update(action='none', reason='no containment defined for this rule')
    return d

def act(d):
    """Carry out d if its mode is auto and the enforcement point exists yet. Returns the outcome text."""
    if d['action'] == 'none':
        return 'no action: ' + d.get('reason', '')
    if d['mode'] == 'off':
        return 'rule is off'
    if d['mode'] == 'approve':
        return 'WAITING for an admin to approve: %s %s%s at %s' % (
            d['action'], d['target'], ' + partner ' + d['partner'] if d.get('partner') else '', d['enforce_at'])
    if d['mode'] == 'dry-run':
        return 'DRY-RUN: would %s %s%s at %s' % (
            d['action'], d['target'], ' + partner ' + d['partner'] if d.get('partner') else '', d['enforce_at'])
    if d['action'] == 'block_ip':
        if d['enforce_at'].startswith('FW1') and not os.path.exists(FW1_KEYFILE):
            return 'auto requested, but FW1 has no API key on mon-01 yet (%s) - nothing done' % FW1_KEYFILE
        try:
            d.update(block(d['target'], d['ttl_s'], d['incident'], d['rule']))
            return 'BLOCKED %s at %s (confirmed on read-back, %.2fs, expires in %d min)' % (
                d['target'], d.get('at') or point(d['target']), d['action_s'], d['ttl_s'] // 60)
        except Exception as e:
            d['error'] = str(e)
            return 'BLOCK FAILED for %s: %s' % (d['target'], e)
    if d['action'] in APP_ACTIONS:
        try:
            r = app_contain(d['action'], d['target'], d.get('duration_s', 900), d['incident'], d['rule'])
            if d.get('partner'):
                p = app_contain(d['action'], d['partner'], d.get('duration_s', 900), d['incident'], d['rule'])
                r = dict(r, changed=r['changed'] + p['changed'], verified=r['verified'] and p['verified'],
                         t_action_done=p['t_action_done'], t_confirmed=p['t_confirmed'] if r['t_confirmed'] else None,
                         action_s=round(p['t_action_done'] - r['t_action_start'], 3),
                         readback={'target': r['readback'], 'partner': p['readback']})
            d.update(r)
            if not r['verified']:
                return 'APP ACTION NOT VERIFIED: %s %s - read-back %s' % (d['action'], d['target'], json.dumps(r['readback']))
            return '%s %s%s at the app (changed %d, confirmed on read-back, %.2fs)' % (
                d['action'].upper(), d['target'], ' + partner ' + d['partner'] if d.get('partner') else '',
                r['changed'], r['action_s'])
        except Exception as e:
            d['error'] = str(e)
            return 'APP ACTION FAILED %s %s: %s' % (d['action'], d['target'], e)
    return 'auto requested, but %s is not supported - nothing done' % d['enforce_at']

def app_contain(action, target, duration_s=900, incident=None, rule=None):
    """POST to api-01 /internal/contain; the app applies the action and reads the
    real state back. Only 'verified' from the app counts as contained."""
    with open(CONTAIN_KEYFILE) as f:
        key = f.read().strip()
    body = json.dumps({'action': action, 'target': target, 'duration_s': duration_s,
                       'incident': incident, 'rule': rule})
    t0 = time.time()
    conn = http.client.HTTPConnection(APP[0], APP[1], timeout=15)
    conn.request('POST', '/internal/contain', body, {'Content-Type': 'application/json', 'x-contain-key': key})
    resp = conn.getresponse()
    raw = resp.read().decode()
    t1 = time.time()
    if resp.status != 200:
        raise RuntimeError('HTTP %d %s' % (resp.status, raw[:160]))
    r = json.loads(raw)
    return {'t_action_start': round(t0, 3), 't_action_done': round(t1, 3),
            't_confirmed': round(t1, 3) if r.get('verified') else None,
            'action_s': round(t1 - t0, 3), 'changed': r.get('changed', 0),
            'verified': bool(r.get('verified')), 'readback': r.get('readback')}

# ------------------------------------------------- console commands
def read_log():
    try:
        with open(LOG) as f:
            out = []
            for line in f:
                try:
                    out.append(json.loads(line))
                except ValueError:
                    pass
            return out
    except OSError:
        return []

def pending(recs=None, now=None):
    """Decisions waiting for an admin that nobody has decided yet (newest first)."""
    recs = read_log() if recs is None else recs
    now = now or time.time()
    decided = {r.get('resolves') for r in recs if r.get('resolves')}
    out = [r for r in recs if str(r.get('outcome', '')).startswith('WAITING for an admin')
           and r.get('incident') not in decided and r.get('t_saw', 0) > now - APPROVE_WINDOW]
    return sorted(out, key=lambda r: -r.get('t_saw', 0))

def _own_target(d, c):
    """True if the admin deciding would be deciding about their own account."""
    me = {str(c.get('admin_id') or '').lower(), str(c.get('admin_email') or '').lower()} - {''}
    return any(str(d.get(k) or '').lower() in me for k in ('target', 'partner'))

def handle_command(c):
    """Carry out one console command. Returns the record written to responder.jsonl."""
    t_pick = time.time()
    who = c.get('admin_name') or c.get('admin_id') or '?'
    base = {'command_id': c['id'], 'command': c['op'], 'decided_by': who, 'decided_by_id': c.get('admin_id'),
            'reason': c.get('reason'), 't_command': c.get('ts'), 't_saw': round(t_pick, 3),
            'responder_lag_s': 0, 'severity': '-'}
    if t_pick - float(c.get('ts', 0)) > CMD_MAX_AGE:
        rec = dict(base, rule='console', incident=None, mode='-', action='none',
                   outcome='DROPPED: command from %s was not picked up within %d s - not run late' % (who, CMD_MAX_AGE))
    elif c['op'] in ('approve', 'reject'):
        waiting = {r['incident']: r for r in pending()}
        d = waiting.get(c.get('incident'))
        if not d:
            rec = dict(base, rule='console', incident=None, resolves=None, mode='-', action='none',
                       outcome='REFUSED: %s is not a pending decision (already decided, stale or unknown)' % c.get('incident'))
        elif _own_target(d, c):
            rec = dict(base, rule='console', incident=None, mode='-', action='none',
                       outcome='REFUSED: %s may not decide an action aimed at their own account' % who)
        elif c['op'] == 'reject':
            rec = {k: d.get(k) for k in ('rule', 'incident', 'title', 'action', 'target', 'enforce_at',
                                         't_incident', 't_first_event', 't_first_received')}
            rec.update(base, resolves=d['incident'], mode='rejected', severity=d.get('severity'),
                       outcome='REJECTED by %s: %s %s not carried out' % (who, d['action'], d['target']))
        else:
            rec = {k: d.get(k) for k in ('rule', 'incident', 'title', 'action', 'target', 'partner', 'enforce_at', 'ttl_s',
                                         'duration_s', 't_incident', 't_first_event', 't_first_received')}
            rec = {k: v for k, v in rec.items() if v is not None}
            # The human wait is part of the time to contain, so keep the original pickup time.
            rec.update(base, resolves=d['incident'], severity=d.get('severity'), t_saw=d['t_saw'],
                       t_approved=round(float(c.get('ts', t_pick)), 3), mode='auto')
            out = act(rec)                    # same code path as an automatic action, allowlist included
            rec['mode'] = 'approved'
            rec['outcome'] = 'APPROVED by %s -> %s' % (who, out)
    elif c['op'] == 'unblock' and c.get('ip') in login_blocks():
        # The same Unblock button lifts a sign-in block at the app.
        ip = c.get('ip')
        rec = dict(base, rule='console', incident=None, mode='-', action='release_login_ip', target=ip)
        try:
            r = app_contain('release_login_ip', ip, 0, None, 'console')
            rec.update(r)
            rec['outcome'] = ('SIGN-IN BLOCK LIFTED for %s by %s (confirmed on read-back)' % (ip, who) if r['verified']
                              else 'LIFT NOT VERIFIED: %s still blocked at the app (asked by %s)' % (ip, who))
        except Exception as e:
            rec['error'] = str(e)
            rec['outcome'] = 'LIFT FAILED for %s: %s' % (ip, e)
        with State() as st:
            also_net = ip in st.blocks
        if also_net:
            try:
                ok = unblock(ip)
                rec['outcome'] += '; network block at %s %s' % (point(ip), 'removed' if ok else 'NOT removed')
            except Exception as e:
                rec['outcome'] += '; network unblock failed: %s' % e
    elif c['op'] == 'unblock':
        ip = c.get('ip')
        rec = dict(base, rule='console', incident=None, mode='-', action='unblock_ip', target=ip)
        try:
            ok = unblock(ip)
            at = point(ip)
            rec['outcome'] = ('UNBLOCKED %s at %s by %s (confirmed gone on read-back)' % (ip, at, who) if ok
                              else 'UNBLOCK NOT VERIFIED: %s still in the %s blocklist (asked by %s)' % (ip, at, who))
        except Exception as e:
            rec['error'] = str(e)
            rec['outcome'] = 'UNBLOCK FAILED for %s: %s' % (ip, e)
    else:
        rec = dict(base, rule='console', incident=None, mode='-', action='none', outcome='REFUSED: unknown command')
    if rec.get('action') in ('block_ip', 'unblock_ip') and not rec['outcome'].startswith(('REFUSED', 'DROPPED')):
        try:
            write_status()        # BEFORE the outcome is written: the console re-reads as soon as it sees it
        except Exception as e:
            print('[responder] status snapshot failed: %s' % e, flush=True)
    write(rec)
    print('[responder] console %s by %s: %s' % (c['op'], who, rec['outcome']), flush=True)
    return rec

def read_commands():
    try:
        with open(CMDS) as f:
            lines = f.readlines()
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            c = json.loads(line)
            if isinstance(c, dict) and c.get('id') and c.get('op'):
                out.append(c)
        except ValueError:
            pass                              # a line still being written: picked up next poll
    return out

def process_commands(done):
    changed = False
    for c in read_commands():
        if c['id'] in done:
            continue
        done.add(c['id'])
        try:
            handle_command(c)
        except Exception as e:
            write({'command_id': c['id'], 'command': c.get('op'), 'rule': 'console', 'incident': None,
                   't_saw': round(time.time(), 3), 'responder_lag_s': 0, 'mode': '-', 'severity': '-',
                   'action': 'none', 'outcome': 'COMMAND FAILED: %s' % e})
        changed = True
    return changed

def write_status():
    """Snapshot for the console: modes, wanted blocks, what R1 really holds."""
    s = {'t': round(time.time(), 3), 'modes': modes()}
    with State() as st:
        s['wanted'] = dict(st.blocks)
    try:
        s['on_r1'] = sorted(R1Api().members())
        s['r1_ok'] = True
    except Exception as e:
        s['on_r1'], s['r1_ok'], s['r1_error'] = [], False, str(e)
    if os.path.exists(FW1_KEYFILE):          # outsiders' blocks live on FW1
        try:
            s['on_fw1'] = sorted(Fw1Api().members())
            s['fw1_ok'] = True
        except Exception as e:
            s['on_fw1'], s['fw1_ok'], s['fw1_error'] = [], False, str(e)
    tmp = STATUS + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(s, f)
    os.replace(tmp, STATUS)
    return s

# The next three are used by the correlator's HTTP handler (same container, same DATA).
def console_view():
    recs = read_log()
    try:
        with open(STATUS) as f:
            status = json.load(f)
    except (OSError, ValueError):
        status = {'t': None, 'modes': modes(), 'wanted': {}, 'on_r1': [], 'r1_ok': None}
    keep = ('t_saw', 'rule', 'severity', 'incident', 'title', 'action', 'target', 'enforce_at', 'mode',
            'outcome', 'decided_by', 'reason', 'command', 'error')
    recent = []
    for r in [r for r in recs if r.get('rule') != 'reconcile'][-40:][::-1]:
        x = {k: r.get(k) for k in keep if r.get(k) is not None}
        x['segments'] = segments(r)
        recent.append(x)
    wait = [{k: r.get(k) for k in ('incident', 't_saw', 'rule', 'severity', 'title', 'action', 'target', 'partner', 'enforce_at')}
            for r in pending(recs)]
    blocks = []
    on = {'R1': set(status.get('on_r1') or []), 'FW1': set(status.get('on_fw1') or [])}
    wanted = status.get('wanted') or {}
    for ip, b in sorted(wanted.items()):
        at = b.get('at', 'R1')
        # 'on_r1' kept as the field name the console reads: "is it really on its enforcement point"
        blocks.append({'ip': ip, 'at': at, 'rule': b.get('rule'), 'incident': b.get('incident'), 'since': b.get('since'),
                       'expires': b.get('expires'), 'on_r1': ip in on[at], 'foreign': False})
    for at in ('R1', 'FW1'):
        for ip in sorted(on[at] - set(wanted)):
            blocks.append({'ip': ip, 'at': at, 'on_r1': True, 'foreign': True})
    # Sign-in blocks at the app (R4), so they can be seen and lifted too.
    for ip, b in sorted(login_blocks(recs).items()):
        blocks.append({'ip': ip, 'at': 'APP', 'rule': b.get('rule'), 'incident': b.get('incident'),
                       'since': b['since'], 'expires': b['expires'], 'on_r1': True, 'foreign': False})
    return {'now': round(time.time(), 3), 'status_at': status.get('t'), 'r1_ok': status.get('r1_ok'),
            'r1_error': status.get('r1_error'), 'modes': status.get('modes') or modes(),
            'pending': wait, 'blocks': blocks, 'recent': recent}

def enqueue(op, admin_id, admin_name, admin_email, reason, incident=None, ip=None):
    """Validate a console command and append it for the loop. Returns the command id."""
    if op not in ('approve', 'reject', 'unblock'):
        raise ValueError('op must be approve, reject or unblock')
    reason = str(reason or '').strip()
    if not 5 <= len(reason) <= 300:
        raise ValueError('a reason of 5-300 characters is required')
    if not admin_id or not UUID_RE.match(str(admin_id)):
        raise ValueError('admin_id must be a user id')
    c = {'id': hashlib.sha256(os.urandom(16)).hexdigest()[:16], 'ts': round(time.time(), 3), 'op': op,
         'admin_id': str(admin_id), 'admin_name': str(admin_name or '')[:64],
         'admin_email': str(admin_email or '')[:254], 'reason': reason}
    if op == 'unblock':
        c['ip'] = str(ipaddress.ip_address(str(ip)))
    else:
        if not incident or len(str(incident)) > 80:
            raise ValueError('incident id required')
        c['incident'] = str(incident)
    line = json.dumps(c, sort_keys=True) + '\n'
    fd = os.open(CMDS, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, line.encode())           # one write() of one line: never interleaves
    finally:
        os.close(fd)
    return c['id']

def wait_result(cmd_id, timeout=20):
    """Wait for the loop to record the outcome of cmd_id. None if still running."""
    end = time.time() + timeout
    while time.time() < end:
        for r in reversed(read_log()[-200:]):
            if r.get('command_id') == cmd_id:
                return r
        time.sleep(0.25)
    return None

def load_seen():
    seen = set()
    try:
        with open(LOG) as f:
            for line in f:
                try:
                    seen.add(json.loads(line)['incident'])
                except (ValueError, KeyError):
                    pass
    except OSError:
        pass
    return seen

def loop():
    seen = load_seen()
    started = time.time()
    last_rec = 0
    done = {r['command_id'] for r in read_log() if r.get('command_id')}   # stale ones left get a DROPPED record
    print('[responder] started; %d decisions on file; modes %s' % (len(seen), modes()), flush=True)
    while True:
        refresh = False
        if time.time() - last_rec >= RECONCILE_EVERY:
            last_rec = time.time()
            refresh = True
            try:
                reconcile()
            except Exception as e:
                print('[responder] reconcile failed: %s' % e, flush=True)
        # admin decisions from the console (approve / reject / unblock)
        refresh = process_commands(done) or refresh
        if refresh:
            try:
                write_status()
            except Exception as e:
                print('[responder] status snapshot failed: %s' % e, flush=True)
        try:
            incs = json.load(urllib.request.urlopen(API, timeout=5))
        except Exception as e:
            print('[responder] incidents unavailable: %s' % e, flush=True)
            time.sleep(POLL * 5)
            continue
        mode_map = modes()
        for inc in reversed(incs):                    # oldest first
            if inc['id'] in seen:
                continue
            seen.add(inc['id'])
            if float(inc.get('first', 0)) < started - 60:
                continue                              # never act on history from before this start
            t_saw = time.time()
            d = decide(inc, mode_map)
            d.update(t_incident=float(inc['first']), t_saw=round(t_saw, 3),
                     responder_lag_s=round(t_saw - float(inc['first']), 3),
                     # Earliest evidence, sensor time and arrival at mon-01
                     t_first_event=inc.get('t_first_event'), t_first_received=inc.get('t_first_received'))
            d['outcome'] = act(d)
            write(d)
            print('[responder] %s %-8s %s' % (d['rule'], d['severity'], d['outcome']), flush=True)
            if d['action'] == 'block_ip' and d.get('t_confirmed'):
                try:
                    write_status()            # the console shows the new block without waiting a minute
                except Exception as e:
                    print('[responder] status snapshot failed: %s' % e, flush=True)
        time.sleep(POLL)

def report():
    recs = []
    try:
        with open(LOG) as f:
            recs = [json.loads(l) for l in f if l.strip()]
    except OSError:
        pass
    if not recs:
        print('  no decisions yet'); return
    for r in recs[-15:]:
        print('  %s %-9s lag %5.2fs  %s' % (time.strftime('%H:%M:%S', time.gmtime(r['t_saw'])), r['rule'], r.get('responder_lag_s', 0), r['outcome']))
    real = [r for r in recs if r['rule'] != 'reconcile' and 'command_id' not in r]
    if real:
        lags = sorted(r['responder_lag_s'] for r in real)
        print('  decisions: %d   responder lag median %.2fs, max %.2fs' % (len(real), lags[len(lags) // 2], lags[-1]))
    acts = [r['action_s'] for r in recs if 'action_s' in r]
    if acts:
        print('  blocks carried out: %d   block + read-back median %.2fs' % (len(acts), sorted(acts)[len(acts) // 2]))
    mttc_report(recs)

def segments(r):
    """Split one decision's time to contain into its stages (seconds), or None.
    MTTC (machine) = confirmed on read-back - earliest sensor event. The attacker-side
    check that the block really holds is measured separately by the attack runs."""
    t0, t_rx, t_inc, t_saw = r.get('t_first_event'), r.get('t_first_received'), r.get('t_incident'), r.get('t_saw')
    t_ok = r.get('t_confirmed')
    if None in (t0, t_inc, t_saw):
        return None
    s = {'transport': (t_rx or t0) - t0, 'detection': t_inc - (t_rx or t0), 'pickup': t_saw - t_inc}
    t_ap = r.get('t_approved')            # an admin decided; the wait is its own stage
    if t_ap:
        s['approval'] = t_ap - t_saw
    if t_ok:
        s['action'] = t_ok - (t_ap or t_saw)
        s['mttc'] = t_ok - t0
    return {k: round(v, 3) for k, v in s.items()}

def mttc_report(recs):
    rows = [(r, segments(r)) for r in recs if r.get('rule') != 'reconcile']
    rows = [(r, s) for r, s in rows if s]
    if not rows:
        return
    print('  time to contain (s): transport -> detection -> responder pickup -> action+read-back = MTTC')
    for r, s in rows[-8:]:
        tail = ('%6.2f  = %6.2f' % (s['action'], s['mttc'])) if 'mttc' in s else '     -  (no action: %s)' % r.get('mode')
        if 'approval' in s:
            tail += '  (incl. %.1fs waiting for %s)' % (s['approval'], r.get('decided_by'))
        print('    %-3s %-16s %6.2f  %6.2f  %6.2f  %s  %s' % (r['rule'], r.get('action', '')[:16], s['transport'],
                                                    s['detection'], s['pickup'], tail, r.get('target') or ''))
    done = sorted(s['mttc'] for _, s in rows if 'mttc' in s)
    if done:
        worst = max(('transport', 'detection', 'pickup', 'approval', 'action'),
                    key=lambda k: sum(s.get(k, 0) for _, s in rows if 'mttc' in s))
        print('  contained: %d   MTTC median %.2fs, max %.2fs   largest share: %s' % (len(done), done[len(done) // 2], done[-1], worst))

def show_blocks():
    actual = {'R1': R1Api().members()}
    if os.path.exists(FW1_KEYFILE):
        actual['FW1'] = Fw1Api().members()
    with State() as st:
        wanted = dict(st.blocks)
    now = time.time()
    print('  on R1 now: %s' % (', '.join(sorted(actual['R1'])) or '(none)'))
    if 'FW1' in actual:
        print('  on FW1 now: %s' % (', '.join(sorted(actual['FW1'])) or '(none)'))
    for ip, b in sorted(wanted.items()):
        at = b.get('at', 'R1')
        print('  wanted: %-16s %s, expires in %d min (%s)' % (
            ip, ('on ' if ip in actual.get(at, set()) else 'MISSING on ') + at, max(0, (b['expires'] - now) // 60), b['rule']))
    print('  modes: %s' % modes())

if __name__ == '__main__':
    a = sys.argv[1:]
    if a == ['report']:
        report()
    elif a == ['blocks']:
        show_blocks()
    elif a == ['reconcile']:
        reconcile(verbose=True)
    elif len(a) in (2, 3) and a[0] == 'block':
        print('  ' + json.dumps(block(a[1], int(a[2]) if len(a) == 3 else TTL)))
        write_status()
    elif len(a) == 2 and a[0] == 'unblock':
        print('  unblocked: %s' % unblock(a[1]))
        write_status()
    elif a == ['pending']:
        for r in pending():
            print('  %s %-3s %-9s %s %s  (%s)' % (time.strftime('%H:%M:%S', time.gmtime(r['t_saw'])), r['rule'],
                                                 r.get('severity'), r.get('action'), r.get('target'), r['incident']))
        print('  %d waiting' % len(pending()))
    elif len(a) in (3, 4) and a[0] == 'contain' and a[1] in APP_ACTIONS:
        print('  ' + json.dumps(app_contain(a[1], a[2], int(a[3]) if len(a) == 4 else 900, 'manual', 'manual')))
    else:
        loop()
