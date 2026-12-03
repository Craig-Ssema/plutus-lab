"""
Tests for the R4 sign-in block length and how the console reports sign-in blocks.
Pure functions only, no network. Run: python3 monitoring/tests/test_responder.py
"""

import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import responder as R

IP = '10.20.10.66'
T = 1_800_000_000.0

def blk(t, dur, ip=IP, verified=True):
    return {'action': 'block_login_ip', 'target': ip, 't_saw': t, 't_confirmed': t + 0.2,
            'duration_s': dur, 'verified': verified, 'rule': 'R4', 'incident': 'i%d' % t}

def check(name, got, want):
    ok = got == want
    print('%s  %s: got %r%s' % ('PASS' if ok else 'FAIL', name, got, '' if ok else ', wanted %r' % want))
    return ok

ok = True
ok &= check('first offence -> short block', R.r4_block_seconds(IP, [], T), R.R4_FIRST_BLOCK)
ok &= check('other address blocked -> still short', R.r4_block_seconds(IP, [blk(T - 300, 120, ip='10.20.10.99')], T), 120)
ok &= check('same burst, first block still on -> same length', R.r4_block_seconds(IP, [blk(T - 30, 120)], T), 120)
ok &= check('came back after the short block -> long', R.r4_block_seconds(IP, [blk(T - 600, 120)], T), R.R4_REPEAT_BLOCK)
ok &= check('came back after more than an hour -> short again', R.r4_block_seconds(IP, [blk(T - 4000, 120)], T), 120)
ok &= check('unverified block does not count', R.r4_block_seconds(IP, [blk(T - 600, 120, verified=False)], T), 120)

lb = R.login_blocks([blk(T - 30, 120)], T)
ok &= check('active block listed', sorted(lb), [IP])
ok &= check('expiry = confirm time + length', round(lb[IP]['expires'], 1), round(T - 30 + 0.2 + 120, 1))
ok &= check('expired block not listed', R.login_blocks([blk(T - 300, 120)], T), {})
rel = {'action': 'release_login_ip', 'target': IP, 'verified': True, 't_saw': T - 10}
ok &= check('lifted block not listed', R.login_blocks([blk(T - 30, 120), rel], T), {})
ok &= check('failed lift leaves it listed', sorted(R.login_blocks([blk(T - 30, 120), dict(rel, verified=False)], T)), [IP])

print('ALL PASS' if ok else 'SOME FAILED')
sys.exit(0 if ok else 1)
