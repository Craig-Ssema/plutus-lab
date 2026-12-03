// Client for the Plutus API with the same interface as the parts of supabase-js the app uses,
// so the existing pages work unchanged. Each table/operation maps to one explicit endpoint.

const API_BASE = import.meta.env?.VITE_LAB_API || '';   // same-origin by default

// Session.
const REFRESH_KEY = 'plutus_lab_refresh';
let accessToken = null;
let refreshToken = null;
let currentUser = null;
const authListeners = new Set();

try { refreshToken = localStorage.getItem(REFRESH_KEY); } catch { /* private mode */ }

function setSession(access, refresh, user) {
  accessToken = access || null;
  refreshToken = refresh || null;
  currentUser = user || null;
  try {
    if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
    else localStorage.removeItem(REFRESH_KEY);
  } catch { /* ignore */ }
  const session = accessToken ? { access_token: accessToken, user: currentUser } : null;
  for (const fn of authListeners) {
    try { fn(accessToken ? 'SIGNED_IN' : 'SIGNED_OUT', session); } catch { /* ignore */ }
  }
}

// ONE refresh at a time.
let refreshing = null;
function refreshSession() {
  if (!refreshToken) return Promise.resolve(false);
  if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

async function doRefresh() {
  // Another tab may have rotated the token since this one loaded: use the newest.
  try { const stored = localStorage.getItem(REFRESH_KEY); if (stored) refreshToken = stored; } catch { /* private mode */ }
  try {
    const r = await fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refresh: refreshToken }),
    });
    // Only a refusal ends the session (400/401/403: the token is bad, revoked or expired).
    if (!r.ok) {
      if (r.status >= 400 && r.status < 500) setSession(null, null, null);
      return false;
    }
    const j = await r.json();
    accessToken = j.access; refreshToken = j.refresh;
    try { localStorage.setItem(REFRESH_KEY, refreshToken); } catch { /* ignore */ }
    return true;
  } catch { return false; }
}

/** One transparent retry after a refresh, then give up. */
async function call(path, { method = 'GET', body, retried = false } = {}) {
  const headers = {};
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(`${API_BASE}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (res.status === 401 && !retried && refreshToken) {
    if (await refreshSession()) return call(path, { method, body, retried: true });
    // refreshSession() already cleared the session if the server refused it;
    // if the refresh could not be checked (5xx / offline), keep it and report the error.
  }

  let payload = null;
  try { payload = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    return { data: null, error: { message: payload?.error || `http_${res.status}`,
                                  status: res.status } };
  }
  return { data: payload, error: null };
}

// The query builder.
class Query {
  constructor(table) {
    this.table = table;
    this.op = 'select';
    this.columns = '*';
    this.filters = [];       // { col, op, value }
    this.orderBy = null;
    this.limitN = null;
    this.rangeN = null;
    this.payload = null;
    this.wantSingle = false;
    this.maybe = false;
  }

  select(cols = '*') { this.columns = cols; if (this.op === 'select') this.op = 'select'; return this; }
  insert(rows)  { this.op = 'insert'; this.payload = rows; return this; }
  update(patch) { this.op = 'update'; this.payload = patch; return this; }
  upsert(rows)  { this.op = 'upsert'; this.payload = rows; return this; }
  delete()      { this.op = 'delete'; return this; }

  eq(col, value)  { this.filters.push({ col, op: 'eq', value }); return this; }
  neq(col, value) { this.filters.push({ col, op: 'neq', value }); return this; }
  in(col, values) { this.filters.push({ col, op: 'in', value: values }); return this; }
  or(expr)        { this.filters.push({ col: null, op: 'or', value: expr }); return this; }

  order(col, opts = {}) { this.orderBy = { col, ascending: opts.ascending !== false }; return this; }
  limit(n) { this.limitN = n; return this; }
  range(from, to) { this.rangeN = { from, to }; return this; }

  single() { this.wantSingle = true; return this; }
  maybeSingle() { this.wantSingle = true; this.maybe = true; return this; }

  /** Value of the first filter on `col`, or undefined. */
  filter(col) { return this.filters.find((f) => f.col === col)?.value; }

  async _run() {
    const handler = ROUTES[this.table]?.[this.op];
    if (!handler) {
      // Loud on purpose. See the note at the top: an unmapped query must
      // never quietly fall through to something generic.
      const msg = `[labClient] No mapping for ${this.op} on "${this.table}". ` +
        `Add it to ROUTES in src/lib/labClient.js and give it a scoped ` +
        `endpoint - do not add a generic table endpoint.`;
      console.error(msg);
      return { data: null, error: { message: msg, code: 'UNMAPPED' } };
    }

    const out = await handler(this);
    if (out.error) return out;

    let data = out.data;
    if (Array.isArray(data)) {
      if (this.orderBy) {
        const { col, ascending } = this.orderBy;
        data = [...data].sort((a, b) => {
          const x = a?.[col], y = b?.[col];
          if (x === y) return 0;
          return (x > y ? 1 : -1) * (ascending ? 1 : -1);
        });
      }
      if (this.rangeN) data = data.slice(this.rangeN.from, this.rangeN.to + 1);
      if (this.limitN != null) data = data.slice(0, this.limitN);
    }

    if (this.wantSingle) {
      const row = Array.isArray(data) ? data[0] : data;
      if (!row && !this.maybe) {
        // supabase-js .single() errors when the row is absent; .maybeSingle()
        // returns null. Call sites branch on exactly that difference.
        return { data: null, error: { message: 'no rows', code: 'PGRST116' } };
      }
      return { data: row ?? null, error: null };
    }
    return { data: data ?? null, error: null };
  }

  then(resolve, reject) { return this._run().then(resolve, reject); }
  catch(fn) { return this._run().catch(fn); }
  finally(fn) { return this._run().finally(fn); }
}

// ROUTES: every (table, operation) the app performs, mapped to a scoped endpoint.
const ROUTES = {
  assets: {
    select: () => call('/api/markets'),
  },
  asset_price_history: {
    select: (q) => call(`/api/markets/${encodeURIComponent(q.filter('symbol') || 'BTC')}/history`),
  },
  trades: {
    select: () => call('/api/tape'),
  },

  profiles: {
    select: async (q) => {
      const username = q.filter('username');
      const id = q.filter('id');
      // Own profile when the filter names the signed-in user; otherwise the public view, whose column
      // list is fixed server-side and does not include phone_number.
      if (id && currentUser?.id === id) return call('/api/me');
      if (id) return call(`/api/users/by-id/${encodeURIComponent(id)}`);
      if (username) return call(`/api/users/${encodeURIComponent(username)}`);
      return call('/api/me');
    },
    update: (q) => call('/api/me', { method: 'PATCH', body: q.payload }),
    upsert: (q) => call('/api/me', { method: 'PATCH', body: q.payload }),
  },

  posts: {
    select: () => call('/api/feed'),
    insert: (q) => call('/api/feed', { method: 'POST',
      body: Array.isArray(q.payload) ? q.payload[0] : q.payload }),
    delete: (q) => call(`/api/feed/${encodeURIComponent(q.filter('id'))}`,
      { method: 'DELETE' }),
  },
  post_likes: {
    select: (q) => call(`/api/feed/${encodeURIComponent(q.filter('post_id'))}/likes`),
    insert: (q) => call(`/api/feed/${encodeURIComponent(
      (Array.isArray(q.payload) ? q.payload[0] : q.payload).post_id)}/like`,
      { method: 'POST', body: {} }),
    delete: (q) => call(`/api/feed/${encodeURIComponent(q.filter('post_id'))}/like`,
      { method: 'DELETE' }),
  },

  community_messages: {
    select: (q) => call(`/api/chat/${encodeURIComponent(q.filter('channel') || 'general')}`),
    insert: (q) => {
      const row = Array.isArray(q.payload) ? q.payload[0] : q.payload;
      return call(`/api/chat/${encodeURIComponent(row.channel || 'general')}`,
        { method: 'POST', body: row });
    },
    delete: (q) => call(`/api/chat/message/${encodeURIComponent(q.filter('id'))}`,
      { method: 'DELETE' }),
  },

  direct_messages: {
    select: (q) => call(`/api/dm/${encodeURIComponent(
      q.filter('receiver_id') || q.filter('sender_id') || '')}`),
    insert: (q) => {
      const row = Array.isArray(q.payload) ? q.payload[0] : q.payload;
      return call(`/api/dm/${encodeURIComponent(row.receiver_id)}`,
        { method: 'POST', body: row });
    },
    update: (q) => call(`/api/dm/message/${encodeURIComponent(q.filter('id'))}`,
      { method: 'PATCH', body: q.payload }),
  },

  groups: {
    select: () => call('/api/groups'),
    insert: (q) => call('/api/groups', { method: 'POST',
      body: Array.isArray(q.payload) ? q.payload[0] : q.payload }),
  },
  group_members: {
    select: (q) => call(`/api/groups/${encodeURIComponent(q.filter('group_id'))}/members`),
    insert: (q) => call(`/api/groups/${encodeURIComponent(
      (Array.isArray(q.payload) ? q.payload[0] : q.payload).group_id)}/join`,
      { method: 'POST', body: {} }),
    delete: (q) => call(`/api/groups/${encodeURIComponent(q.filter('group_id'))}/leave`,
      { method: 'DELETE' }),
  },
  group_messages: {
    select: (q) => call(`/api/groups/${encodeURIComponent(q.filter('group_id'))}/messages`),
    insert: (q) => {
      const row = Array.isArray(q.payload) ? q.payload[0] : q.payload;
      return call(`/api/groups/${encodeURIComponent(row.group_id)}/messages`,
        { method: 'POST', body: row });
    },
  },
  group_invites: {
    select: () => call('/api/groups/invites'),
    // Group_id goes in the PATH, not just the body: the API checks that the caller is a member of that
    // group before creating the invite, and the thing being authorised belongs in the URL it is
    // authorising.
    insert: (q) => {
      const row = Array.isArray(q.payload) ? q.payload[0] : q.payload;
      return call(`/api/groups/${encodeURIComponent(row.group_id)}/invites`,
        { method: 'POST', body: row });
    },
    update: (q) => call(`/api/groups/invites/${encodeURIComponent(q.filter('id'))}`,
      { method: 'PATCH', body: q.payload }),
  },

  follows: {
    select: (q) => call(`/api/users/${encodeURIComponent(q.filter('following_id') || '')}/followers`),
    insert: (q) => call(`/api/users/${encodeURIComponent(
      (Array.isArray(q.payload) ? q.payload[0] : q.payload).following_id)}/follow`,
      { method: 'POST', body: {} }),
    delete: (q) => call(`/api/users/${encodeURIComponent(q.filter('following_id'))}/follow`,
      { method: 'DELETE' }),
  },

  watchlist: {
    select: () => call('/api/me/watchlist'),
    insert: (q) => call('/api/me/watchlist', { method: 'POST',
      body: Array.isArray(q.payload) ? q.payload[0] : q.payload }),
    delete: (q) => call(`/api/me/watchlist/${encodeURIComponent(q.filter('asset_id') || q.filter('symbol'))}`,
      { method: 'DELETE' }),
  },
  user_watchlist: {
    select: () => call('/api/me/watchlist'),
    insert: (q) => call('/api/me/watchlist', { method: 'POST',
      body: Array.isArray(q.payload) ? q.payload[0] : q.payload }),
    delete: (q) => call(`/api/me/watchlist/${encodeURIComponent(q.filter('symbol'))}`,
      { method: 'DELETE' }),
  },

  orders: {
    select: () => call('/api/me/orders'),
  },

  online_users: {
    select: () => call('/api/presence'),
    insert: () => call('/api/presence', { method: 'POST', body: {} }),
    upsert: () => call('/api/presence', { method: 'POST', body: {} }),
    delete: () => call('/api/presence', { method: 'DELETE' }),
  },
};

// Realtime.
let ws = null;
let wsReady = false;
const pending = [];
const chanHandlers = new Map();   // channel -> Set<{ event, cb }>

function wsUrl() {
  if (API_BASE) return API_BASE.replace(/^http/, 'ws') + '/ws';
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

function ensureSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  if (!accessToken) return;
  ws = new WebSocket(wsUrl());
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'auth', token: accessToken })); };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'auth' && msg.ok) {
      wsReady = true;
      while (pending.length) ws.send(JSON.stringify(pending.shift()));
      return;
    }
    if (msg.type === 'session_revoked') {
      // The server has contained this session.
      setSession(null, null, null);
      return;
    }
    for (const h of chanHandlers.get(msg.channel) ?? []) {
      if (!h.event || h.event === '*' || h.event === msg.event) {
        try { h.cb(msg.payload, msg); } catch { /* handler's problem */ }
      }
    }
  };
  ws.onclose = () => { wsReady = false; ws = null; };
  ws.onerror = () => { /* onclose follows */ };
}

function send(obj) {
  ensureSocket();
  if (wsReady && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  else pending.push(obj);
}

function channel(name) {
  // Supabase-js names channels freely; the lab server expects markets | tape | chat:<c> | group:<id>
  // | user:<id>.
  const api = {
    on(_type, filterOrCb, maybeCb) {
      const cb = typeof filterOrCb === 'function' ? filterOrCb : maybeCb;
      const event = typeof filterOrCb === 'object' ? filterOrCb?.event : undefined;
      if (!chanHandlers.has(name)) chanHandlers.set(name, new Set());
      chanHandlers.get(name).add({ event, cb });
      return api;
    },
    subscribe(cb) {
      send({ type: 'subscribe', channel: name });
      if (typeof cb === 'function') cb('SUBSCRIBED');
      return api;
    },
    unsubscribe() { send({ type: 'unsubscribe', channel: name }); return api; },
  };
  return api;
}

function removeChannel(chan) {
  if (chan?.unsubscribe) chan.unsubscribe();
}

// Storage. Two call sites, both avatars.
const storage = {
  from(bucket) {
    return {
      // Raw bytes, not multipart.
      async upload(path, file) {
        const headers = { 'content-type': file?.type || 'application/octet-stream' };
        if (accessToken) headers.authorization = `Bearer ${accessToken}`;
        const r = await fetch(
          `${API_BASE}/api/storage/${encodeURIComponent(bucket)}/${encodeURIComponent(path)}`,
          { method: 'POST', headers, body: file });
        if (!r.ok) return { data: null, error: { message: `upload_failed_${r.status}` } };
        // The response carries the real path the server chose; callers that then ask for
        // getPublicUrl(path) with their OWN path would get a 404, so hand back the server's under both
        // names supabase-js uses.
        const j = await r.json();
        return { data: { ...j, path: j.path, Key: j.path }, error: null };
      },
      // Absolute when the caller already has a server-issued '/api/...' url
      // (that is what upload returns and what profiles.avatar_url stores).
      getPublicUrl(p) {
        const str = String(p || '');
        if (str.startsWith('/api/') || str.startsWith('http'))
          return { data: { publicUrl: str.startsWith('http') ? str : `${API_BASE}${str}` } };
        return { data: { publicUrl: `${API_BASE}/api/storage/${encodeURIComponent(bucket)}/${encodeURIComponent(str)}` } };
      },
    };
  },
};

// Auth, in supabase-js's shape.
const auth = {
  async signInWithPassword({ email, password }) {
    const r = await call('/api/auth/login', { method: 'POST', body: { email, password } });
    if (r.error) return { data: { user: null, session: null }, error: r.error };
    setSession(r.data.access, r.data.refresh, null);
    const me = await call('/api/me');
    setSession(accessToken, refreshToken, me.data);
    return { data: { user: me.data, session: { access_token: accessToken, user: me.data } },
             error: null };
  },

  async signUp({ email, password, options }) {
    const r = await call('/api/auth/register', { method: 'POST',
      body: { email, password, username: options?.data?.username, invite: options?.data?.invite || undefined } });
    if (r.error) return { data: { user: null, session: null }, error: r.error };
    setSession(r.data.access, r.data.refresh, null);
    const me = await call('/api/me');
    setSession(accessToken, refreshToken, me.data);
    return { data: { user: me.data, session: { access_token: accessToken, user: me.data } },
             error: null };
  },

  async signOut() {
    if (accessToken) await call('/api/auth/logout', { method: 'POST', body: {} });
    setSession(null, null, null);
    try { ws?.close(); } catch { /* ignore */ }
    return { error: null };
  },

  async getUser() {
    if (!accessToken && refreshToken) await refreshSession();
    if (!accessToken) return { data: { user: null }, error: null };
    const me = await call('/api/me');
    if (!me.error) currentUser = me.data;
    return { data: { user: me.data ?? null }, error: me.error };
  },

  async getSession() {
    if (!accessToken && refreshToken) await refreshSession();
    if (!accessToken) return { data: { session: null }, error: null };
    if (!currentUser) { const me = await call('/api/me'); currentUser = me.data; }
    return { data: { session: { access_token: accessToken, user: currentUser } }, error: null };
  },

  onAuthStateChange(cb) {
    authListeners.add(cb);
    return { data: { subscription: { unsubscribe: () => authListeners.delete(cb) } } };
  },
};

/**
 * The current access token, for code that is NOT pretending to be
 * supabase-js (competitions, and anything else written against the lab API
 * directly).
 *
 * Exported as a function, not a value: the token is rotated on refresh, so
 * anything that captured the value once would keep sending a dead one.
 */
/** A fresh access token (refreshing first), for long-lived streams that cannot
 *  use call()'s retry - the SOC page's event stream reconnects with this. */
export async function freshAccessToken() {
  await refreshSession();
  return accessToken;
}

export function getAccessToken() {
  return accessToken;
}

/** call() for code written against the lab API directly: { data, error }, one refresh retry. */
export function apiCall(path, opts) {
  return call(path, opts);
}

/** Run fn on every sign-in / sign-out (caches keyed to the user clear themselves here). */
export function onSessionChange(fn) {
  authListeners.add(fn);
  return () => authListeners.delete(fn);
}

export const supabase = {
  from: (table) => new Query(table),
  auth,
  channel,
  removeChannel,
  storage,
  // Present so an accidental .rpc() fails loudly rather than as "undefined
  // is not a function" three frames deep.
  rpc: async (name) => ({ data: null,
    error: { message: `[labClient] rpc("${name}") is not implemented. ` +
      `RPCs existed to work around RLS recursion; with no RLS, write a ` +
      `scoped endpoint instead.`, code: 'UNMAPPED' } }),
};

export default supabase;
