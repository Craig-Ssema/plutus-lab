// Responder controls for the admin security page: list pending approvals and active blocks,
// and forward approve / reject / unblock commands to the monitoring host.

import zlib from 'node:zlib';
import { one } from '../lib/db.js';
import { audit, AUDIT } from '../lib/audit.js';

const MON = process.env.MON_CONSOLE_URL || 'http://10.20.40.10:8080';
const KEY = process.env.RESPONDER_CONSOLE_KEY || '';
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const INCIDENT = /^[\w.:\-]{1,80}$/;

async function mon(path, { method = 'GET', body, timeoutMs = 8000 } = {}) {
  const res = await fetch(`${MON}${path}`, {
    method,
    // gzip: the lab's data path is lossy; fetch decodes it transparently
    headers: { 'content-type': 'application/json', 'x-console-key': KEY, 'accept-encoding': 'gzip' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

// ---- the SOC page ----------------------------------------------------------
//   GET /api/admin/soc          one snapshot (first paint)
//   GET /api/admin/soc/stream   server-sent events, a snapshot every 2 s
// The browser reads the stream with fetch, because EventSource can't send the Authorization header.
const STREAM_EVERY_MS = 2000;
const STREAM_MAX_MS = 10 * 60 * 1000;
const STREAMS_PER_USER = 2;
const openStreams = new Map();       // userId -> count

export function mountSocStream(app, { requireAuth, requireAdmin, wrap }) {
  app.get('/api/admin/soc', requireAuth, requireAdmin, wrap(async (req, res) => {
    if (!KEY) return res.status(503).json({ error: 'not configured (RESPONDER_CONSOLE_KEY)' });
    try {
      const r = await mon('/api/soc', { timeoutMs: 6000 });
      if (r.status !== 200) return res.status(502).json({ error: `mon-01 answered ${r.status}` });
      // gzip here too: ~50 KB of JSON is ~10 KB compressed, and the api-01 -> web-01 hop
      // Crosses R1, where the nested lab moves ~20 KB/s (measured 2.3 s plain).
      const body = Buffer.from(JSON.stringify(r.data));
      if (/\bgzip\b/.test(req.get('accept-encoding') || '')) {
        res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip',
                  Vary: 'Accept-Encoding', 'Cache-Control': 'no-store' });
        return res.send(zlib.gzipSync(body, { level: 6 }));
      }
      res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).send(body);
    } catch (err) {
      res.status(502).json({ error: 'mon-01 unreachable', detail: err.name });
    }
  }));

  app.get('/api/admin/soc/stream', requireAuth, requireAdmin, (req, res) => {
    if (!KEY) return res.status(503).json({ error: 'not configured (RESPONDER_CONSOLE_KEY)' });
    const uid = req.auth.userId;
    if ((openStreams.get(uid) || 0) >= STREAMS_PER_USER) return res.status(429).json({ error: 'too many open streams' });
    openStreams.set(uid, (openStreams.get(uid) || 0) + 1);
    // gzip with a sync flush after every event: each event still arrives on its own, at a
    // fraction of the size (the lab path is lossy). nginx passes it through as-is.
    const gz = /\bgzip\b/.test(req.get('accept-encoding') || '');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
      ...(gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
    });
    const z = gz ? zlib.createGzip({ level: 6 }) : null;
    if (z) { z.pipe(res); z.on('error', () => finish()); }
    const send = (s) => {
      if (!z) return res.write(s);
      z.write(s);
      z.flush(zlib.constants.Z_SYNC_FLUSH);
    };
    let closed = false, timer = null;
    const started = Date.now();
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      openStreams.set(uid, Math.max(0, (openStreams.get(uid) || 1) - 1));
      try { if (z) z.end(); else res.end(); } catch { /* already gone */ }
    };
    send('retry: 3000\n\n');
    req.on('close', finish);
    const tick = async () => {
      if (closed) return;
      const t0 = Date.now();
      if (t0 - started > STREAM_MAX_MS) { send('event: bye\ndata: {}\n\n'); return finish(); }
      try {
        const r = await mon('/api/soc', { timeoutMs: 4000 });
        if (closed) return;
        if (r.status === 200) send(`event: soc\ndata: ${JSON.stringify(r.data)}\n\n`);
        else send(`event: down\ndata: ${JSON.stringify({ error: `mon-01 answered ${r.status}` })}\n\n`);
      } catch (err) {
        if (closed) return;
        send(`event: down\ndata: ${JSON.stringify({ error: 'mon-01 unreachable' })}\n\n`);
      }
      // every 2 s from the START of the fetch, so a slow mon-01 hop does not stretch the cadence
      if (!closed) timer = setTimeout(tick, Math.max(250, STREAM_EVERY_MS - (Date.now() - t0)));
    };
    tick();
  });
}

export function mountResponderConsole(app, { requireAuth, requireAdmin, wrap }) {
  app.get('/api/admin/responder', requireAuth, requireAdmin, wrap(async (_req, res) => {
    if (!KEY) return res.status(503).json({ error: 'responder console not configured (RESPONDER_CONSOLE_KEY)' });
    try {
      const r = await mon('/api/responder');
      if (r.status !== 200) return res.status(502).json({ error: `mon-01 answered ${r.status}` });
      res.json(r.data);
    } catch (err) {
      res.status(502).json({ error: 'mon-01 unreachable', detail: err.name });
    }
  }));

  app.post('/api/admin/responder/command', requireAuth, requireAdmin, wrap(async (req, res) => {
    if (!KEY) return res.status(503).json({ error: 'responder console not configured (RESPONDER_CONSOLE_KEY)' });
    const { op, incident, ip } = req.body || {};
    const reason = String(req.body?.reason || '').trim();
    if (!['approve', 'reject', 'unblock'].includes(op)) return res.status(400).json({ error: 'op must be approve, reject or unblock' });
    if (reason.length < 5 || reason.length > 300) return res.status(400).json({ error: 'a reason (5-300 characters) is required' });
    if (op === 'unblock' && !IPV4.test(String(ip || ''))) return res.status(400).json({ error: 'ip must be an IPv4 address' });
    if (op !== 'unblock' && !INCIDENT.test(String(incident || ''))) return res.status(400).json({ error: 'incident id required' });

    const me = await one(
      `SELECT u.email, p.username FROM users u LEFT JOIN profiles p ON p.id = u.id WHERE u.id = $1`,
      [req.auth.userId]);
    const subject = op === 'unblock' ? `unblock:${ip}` : `${op}:${incident}`;
    const base = { severity: 'high', userId: req.auth.userId, sessionId: req.auth.sessionId,
                   ip: req.clientIp, subject };
    await audit(AUDIT.RESPONDER_ACTION, { ...base, detail: { by: 'admin', op, incident, target_ip: ip, reason, stage: 'requested' } });

    let r;
    try {
      r = await mon('/api/responder/command', {
        method: 'POST', timeoutMs: 25000,      // web-01 allows /api/ 30 s
        body: { op, incident, ip, reason, admin_id: req.auth.userId,
                admin_name: me?.username || null, admin_email: me?.email || null },
      });
    } catch (err) {
      await audit(AUDIT.RESPONDER_ACTION, { ...base, detail: { by: 'admin', op, stage: 'failed', error: 'mon-01 unreachable' } });
      return res.status(502).json({ error: 'mon-01 unreachable', detail: err.name });
    }
    const outcome = r.data?.outcome || (r.status === 202 ? 'queued - the responder is still working on it' : r.data?.error);
    await audit(AUDIT.RESPONDER_ACTION, { ...base, detail: { by: 'admin', op, stage: r.data?.status || 'error',
                                                             command_id: r.data?.command_id, outcome } });
    if (r.status === 400) return res.status(400).json({ error: r.data?.error || 'refused' });
    if (r.status !== 200 && r.status !== 202) return res.status(502).json({ error: `mon-01 answered ${r.status}` });
    res.status(r.status).json({ status: r.data.status, command_id: r.data.command_id, outcome, error: r.data.error || null });
  }));
}
