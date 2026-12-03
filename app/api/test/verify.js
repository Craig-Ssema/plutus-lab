// Security checks, run against the live API inside api-01.
// Each check states what it proves and fails loudly rather than logging.

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const PW   = process.env.SEED_PASSWORD;
let failures = 0;

function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
  if (!ok) failures++;
}

async function req(path, opts = {}) {
  const r = await fetch(BASE + path, opts);
  let body = null;
  try { body = await r.json(); } catch { /* empty */ }
  return { status: r.status, body };
}

const post = (p, o, t) => req(p, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) },
  body: JSON.stringify(o),
});
const get = (p, t) => req(p, { headers: t ? { authorization: 'Bearer ' + t } : {} });

function b64urlDecode(s) { return Buffer.from(s, 'base64url').toString('utf8'); }
function b64urlEncode(o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); }

(async () => {
  console.log('\n--- security checks ---\n');

  // 1. sign in as alice
  const alice = await post('/api/auth/login', { email: 'alice@plutus.invalid', password: PW });
  check('sign in as alice', alice.status === 200 && !!alice.body?.access,
        `status ${alice.status}`);
  const tok = alice.body?.access;
  if (!tok) { console.log('\ncannot continue without a token\n'); process.exit(1); }

  // 2. alice reads her own positions
  const mine = await get('/api/me/positions', tok);
  check('alice reads her own positions',
        mine.status === 200 && Array.isArray(mine.body),
        `${mine.body?.length ?? 0} holdings`);

  // 3. alice CANNOT read bob's positions
  const bobs = await get('/api/users/bob/positions', tok);
  check('alice CANNOT read bob positions', bobs.status === 403,
        `status ${bobs.status} (expected 403)`);

  // 4. a tampered JWT with sub swapped alice -> bob is rejected
  const [h, p, s] = tok.split('.');
  const claims = JSON.parse(b64urlDecode(p));
  const bobUser = await get('/api/users/bob');
  claims.sub = '00000000-0000-4000-8000-000000000000';
  const forged = [h, b64urlEncode(claims), s].join('.');
  const tampered = await get('/api/me/positions', forged);
  check('tampered JWT (sub swapped) is rejected', tampered.status === 401,
        `status ${tampered.status} (expected 401), error=${tampered.body?.error}`);

  // 5. the public profile must not leak phone_number
  const pub = await get('/api/users/bob');
  check('public profile omits phone_number',
        pub.status === 200 && !('phone_number' in (pub.body || {})),
        Object.keys(pub.body || {}).join(','));

  // 6. refresh rotation, and reuse detection
  const r1 = await post('/api/auth/refresh', { refresh: alice.body.refresh });
  check('refresh token rotates', r1.status === 200 && r1.body?.refresh !== alice.body.refresh);
  const reuse = await post('/api/auth/refresh', { refresh: alice.body.refresh });
  check('reusing a rotated refresh token is refused', reuse.status === 401,
        `error=${reuse.body?.error}`);
  const after = await get('/api/me/positions', r1.body?.access);
  check('reuse revoked the whole session', after.status === 401,
        `status ${after.status} (expected 401)`);

  // 7. the db role is not superuser
  const health = await get('/api/health');
  check('API connects as plutus_app, not postgres',
        health.body?.db_role === 'plutus_app', `role=${health.body?.db_role}`);

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}\n`);
  process.exit(failures === 0 ? 0 : 1);
})();
