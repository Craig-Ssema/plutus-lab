"""
Offline check of the console command path (approve, reject, unblock).
Router and app calls are stubbed; state goes to a throwaway directory.

Run: MON_DATA=/tmp/rt python3 monitoring/tests/test_console_commands.py
"""

import json, os, sys, time
assert os.environ.get('MON_DATA', '').startswith('/tmp/'), 'run with MON_DATA=/tmp/...'
os.makedirs(os.environ['MON_DATA'], exist_ok=True)
for f in os.listdir(os.environ['MON_DATA']):
    os.remove(os.path.join(os.environ['MON_DATA'], f))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import responder as R

calls = []
R.block = lambda ip, ttl=0, inc=None, rule=None: calls.append(('block', ip)) or {
    't_action_start': time.time(), 't_action_done': time.time(), 't_confirmed': time.time(), 'action_s': 0.1, 'expires': 0}
R.unblock = lambda ip: calls.append(('unblock', ip)) or True
R.app_contain = lambda a, t, d=900, i=None, r=None: calls.append((a, t)) or {
    't_action_start': time.time(), 't_action_done': time.time(), 't_confirmed': time.time(),
    'action_s': 0.05, 'changed': 1, 'verified': True, 'readback': {}}
R.R1Api = None                                  # any real R1 call would blow up

ADMIN, OTHER = '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222'
now = time.time()
def waiting(inc, rule, action, target, age=5, partner=None):
    R.write({'partner': partner,'incident': inc, 'rule': rule, 'severity': 'high', 'title': 't', 'mode': 'approve', 'action': action,
             'target': target, 'enforce_at': 'R1 address-group BLOCKLIST' if action == 'block_ip' else 'app', 'ttl_s': 60, 't_first_event': now - age - 1, 't_incident': now - age,
             't_saw': now - age, 'responder_lag_s': 0,
             'outcome': 'WAITING for an admin to approve: %s %s at x' % (action, target)})
waiting('i-block', 'R2', 'block_ip', '10.20.10.66')
waiting('i-self', 'R7', 'suspend_entries', ADMIN)
waiting('i-old', 'R7', 'suspend_entries', OTHER, age=R.APPROVE_WINDOW + 10)
waiting('i-rej', 'R7', 'suspend_entries', OTHER)
THIRD = '33333333-3333-3333-3333-333333333333'
FOURTH = '44444444-4444-4444-4444-444444444444'
waiting('i-pair', 'R7', 'suspend_entries', FOURTH, partner=THIRD)
waiting('i-pairself', 'R7', 'suspend_entries', FOURTH, partner=ADMIN)

checks = []
def check(name, cond):
    checks.append(cond); print('  %s  %s' % ('PASS' if cond else 'FAIL', name))

check('pending lists 5, not the stale one', sorted(p['incident'] for p in R.pending()) == ['i-block', 'i-pair', 'i-pairself', 'i-rej', 'i-self'])
for bad in [dict(op='nuke'), dict(op='approve', incident='i-block', reason='no'),
            dict(op='unblock', ip='not-an-ip', reason='valid reason'), dict(op='approve', reason='valid reason')]:
    try:
        R.enqueue(bad.pop('op'), ADMIN, 'adm', 'a@x', bad.pop('reason', ''), **bad); check('enqueue refuses bad input', False)
    except ValueError:
        check('enqueue refuses bad input', True)

done = set()
R.enqueue('approve', ADMIN, 'adm', 'a@x', 'scan from dmz', incident='i-block')
R.enqueue('approve', ADMIN, 'adm', 'a@x', 'approving myself', incident='i-self')
R.enqueue('reject', ADMIN, 'adm', 'a@x', 'false alarm', incident='i-rej')
R.enqueue('approve', ADMIN, 'adm', 'a@x', 'second time', incident='i-block')
R.enqueue('unblock', ADMIN, 'adm', 'a@x', 'lift it', ip='198.51.100.7')
R.enqueue('approve', ADMIN, 'adm', 'a@x', 'wash pair', incident='i-pair')
R.enqueue('approve', ADMIN, 'adm', 'a@x', 'my partner', incident='i-pairself')
with open(R.CMDS, 'a') as f:                    # a command nobody picked up in time
    f.write(json.dumps({'id': 'old1', 'ts': now - R.CMD_MAX_AGE - 5, 'op': 'unblock', 'ip': '198.51.100.8',
                        'admin_id': ADMIN, 'reason': 'late'}) + '\n')
R.process_commands(done)
out = {r['command_id']: r for r in R.read_log() if r.get('command_id')}
o = [r['outcome'] for r in R.read_log() if r.get('command_id')]
check('approve block ran block() once', calls.count(('block', '10.20.10.66')) == 1)
check('approve recorded admin + reason', any('APPROVED by adm' in x for x in o))
check('approved block reported as BLOCKED at R1', any('BLOCKED 10.20.10.66 at R1' in x for x in o))
check('self decision refused', any('own account' in x for x in o) and ('suspend_entries', ADMIN) not in calls)
check('reject recorded, nothing done', any(x.startswith('REJECTED by adm') for x in o) and ('suspend_entries', OTHER) not in calls)
check('second approve refused', sum('not a pending decision' in x for x in o) == 1)
check('unblock ran', ('unblock', '198.51.100.7') in calls)
check('late command dropped, not run', ('unblock', '198.51.100.8') not in calls and any(x.startswith('DROPPED') for x in o))
check('wash approval suspends BOTH sides', ('suspend_entries', FOURTH) in calls and ('suspend_entries', THIRD) in calls)
check('admin who is the partner is refused', sum('own account' in x for x in [r['outcome'] for r in R.read_log() if r.get('command_id')]) == 2)
check('pending now i-self + i-pairself', sorted(p['incident'] for p in R.pending()) == ['i-pairself', 'i-self'])
n = len(calls); R.process_commands(done)
check('commands are not re-run', len(calls) == n)
ap = next(r for r in R.read_log() if r.get('command') == 'approve' and r.get('resolves') == 'i-block')
s = R.segments(ap)
check('MTTC has an approval stage, and adds up', s and 'approval' in s and
      abs(s['transport'] + s['detection'] + s['pickup'] + s['approval'] + s['action'] - s['mttc']) < 0.01)
check('outside source blocks at FW1, inside at R1', R.point('203.0.113.66') == 'FW1' and R.point('10.20.10.66') == 'R1')
dd = R.decide({'id': 'x', 'rule': 'R2', 'key': 'src:203.0.113.66', 'title': 't'}, {'R2': 'auto'})
check('R2 from outside -> FW1 alias', dd.get('enforce_at') == 'FW1 alias EXT_BLOCKLIST' and dd.get('action') == 'block_ip')
check('FW1 without an API key does nothing, says so', 'no API key' in R.act(dict(dd)))
v = R.console_view()
check('console_view shape', set(v) >= {'pending', 'blocks', 'recent', 'modes'} and v['recent'][0].get('command') == 'unblock')
print('selftest: %d/%d' % (sum(checks), len(checks)))
sys.exit(0 if all(checks) else 1)
