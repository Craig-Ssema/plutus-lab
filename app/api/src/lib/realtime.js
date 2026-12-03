// WebSocket server for live updates. Sockets must sign in within 10 seconds, can only join
// channels they are allowed to see, and are disconnected when their session is revoked.

import { WebSocketServer } from 'ws';
import { verifyAccessToken } from './tokens.js';
import { one } from './db.js';
import { audit, AUDIT } from './audit.js';

// channel -> Set<socket>
const channels = new Map();

const PUBLIC_CHANNELS = new Set(['markets', 'tape']);
const isChatChannel = (c) => c.startsWith('chat:');
const isGroupChannel = (c) => c.startsWith('group:');
const isUserChannel = (c) => c.startsWith('user:');

async function maySubscribe(sock, channel) {
  if (PUBLIC_CHANNELS.has(channel)) return true;
  if (isChatChannel(channel)) return true;              // community chat is app-wide
  if (isUserChannel(channel)) {
    // Only your own.
    return channel === `user:${sock.auth.userId}`;
  }
  if (isGroupChannel(channel)) {
    const gid = channel.slice('group:'.length);
    return !!(await one(
      `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`,
      [gid, sock.auth.userId]));
  }
  return false;
}

function join(sock, channel) {
  if (!channels.has(channel)) channels.set(channel, new Set());
  channels.get(channel).add(sock);
  sock.channels.add(channel);
}

function leaveAll(sock) {
  for (const c of sock.channels) {
    channels.get(c)?.delete(sock);
    if (channels.get(c)?.size === 0) channels.delete(c);
  }
  sock.channels.clear();
}

/** Publish to a channel. Sockets whose session died are dropped, not fed. */
export function publish(channel, event, payload) {
  const subs = channels.get(channel);
  if (!subs || !subs.size) return 0;
  const msg = JSON.stringify({ channel, event, payload,
                               at: new Date().toISOString() });
  let sent = 0;
  for (const sock of subs) {
    if (sock.readyState !== sock.OPEN) continue;
    sock.send(msg); sent++;
  }
  return sent;
}

export function attachRealtime(server) {
  // NoServer + an explicit upgrade handler, so a request to any other path is destroyed rather than
  // upgraded.
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/ws')) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (sock, req) => {
    sock.channels = new Set();
    sock.auth = null;
    sock.isAlive = true;
    sock.ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
              || req.socket.remoteAddress;
    sock.on('pong', () => { sock.isAlive = true; });

    // A socket that has not authenticated within 10s is closed.
    const authTimer = setTimeout(() => {
      if (!sock.auth) sock.close(4401, 'auth timeout');
    }, 10_000);

    sock.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString().slice(0, 4096)); }
      catch { return sock.send(JSON.stringify({ error: 'bad_json' })); }

      if (msg.type === 'auth') {
        try {
          const claims = await verifyAccessToken(msg.token);
          const session = await one(
            `SELECT s.id, s.user_id, s.revoked_at
               FROM user_sessions s JOIN users u ON u.id = s.user_id
              WHERE s.id = $1 AND u.deleted_at IS NULL`, [claims.sid]);
          if (!session || session.revoked_at)
            return sock.close(4401, 'session_revoked');
          sock.auth = { userId: session.user_id, sessionId: session.id };
          clearTimeout(authTimer);
          sock.send(JSON.stringify({ type: 'auth', ok: true }));
        } catch {
          sock.close(4401, 'invalid_token');
        }
        return;
      }

      if (!sock.auth) return sock.close(4401, 'not_authenticated');

      if (msg.type === 'subscribe') {
        const channel = String(msg.channel || '');
        if (!(await maySubscribe(sock, channel))) {
          // Subscribing to a channel you are not entitled to is the same class of event as an IDOR on a REST
          // route, and it is recorded the same way.
          await audit(AUDIT.AUTHZ_DENIED, {
            severity: 'medium', userId: sock.auth.userId,
            sessionId: sock.auth.sessionId, ip: sock.ip,
            subject: `ws:${channel}`, detail: { action: 'subscribe' },
          });
          return sock.send(JSON.stringify({ error: 'forbidden', channel }));
        }
        join(sock, channel);
        return sock.send(JSON.stringify({ type: 'subscribed', channel }));
      }

      if (msg.type === 'unsubscribe') {
        const c = String(msg.channel || '');
        channels.get(c)?.delete(sock);
        sock.channels.delete(c);
      }
    });

    sock.on('close', () => { clearTimeout(authTimer); leaveAll(sock); });
  });

  // Every 30s: drop dead sockets, and re-check that each session is still live.
  const sweep = setInterval(async () => {
    for (const sock of wss.clients) {
      if (!sock.isAlive) { leaveAll(sock); sock.terminate(); continue; }
      sock.isAlive = false;
      sock.ping();
      if (!sock.auth) continue;
      const live = await one(
        `SELECT 1 FROM user_sessions
          WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()`,
        [sock.auth.sessionId]).catch(() => null);
      if (!live) {
        sock.send(JSON.stringify({ type: 'session_revoked' }));
        leaveAll(sock);
        sock.close(4401, 'session_revoked');
      }
    }
  }, 30_000);

  return { wss, stop: () => clearInterval(sweep) };
}
