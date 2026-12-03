// Security endpoints: a user's own sessions and sign-in history, and the admin views.

import { getAccessToken, freshAccessToken } from '@/lib/labClient';

const API = import.meta.env?.VITE_LAB_API || '';

async function call(path, { method = 'GET', body, retried = false } = {}) {
  const headers = { 'content-type': 'application/json' };
  const t = getAccessToken();
  if (t) headers.authorization = `Bearer ${t}`;
  const res = await fetch(`${API}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  // The access token is short-lived. A console left open (the SOC page's live feed renews its
  // Own) sent Unblock with an expired one and got 401 2026-10-30). Renew once, retry.
  if (res.status === 401 && !retried && (await freshAccessToken())) {
    return call(path, { method, body, retried: true });
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) return { data: null, error: { status: res.status, ...(data || {}) } };
  return { data, error: null };
}

// ---- mine -----------------------------------------------------------------
export const mySessions   = ()   => call('/api/me/sessions');
export const revokeMine   = (id) => call(`/api/me/sessions/${id}`, { method: 'DELETE' });
export const myLogins     = ()   => call('/api/me/logins');
export const myKeys       = ()   => call('/api/me/keys');
export const createKey    = (b)  => call('/api/me/keys', { method: 'POST', body: b });
export const revokeKey    = (id) => call(`/api/me/keys/${id}`, { method: 'DELETE' });

// ---- everyone's (admin) ---------------------------------------------------
export const auditEvents  = (q = '') => call(`/api/admin/audit${q}`);
export const allSessions  = ()   => call('/api/admin/sessions');
export const adminRevoke  = (id) => call(`/api/admin/sessions/${id}/revoke`,
                                         { method: 'POST', body: {} });

// ---- automatic response ----------------------------------------------------
// Forwarded by api-01 to the responder on mon-01. Every command needs a reason
// and is audited server-side with the admin who sent it.
export const responderState   = ()  => call('/api/admin/responder');
export const socSnapshot      = ()  => call('/api/admin/soc');
export const SOC_STREAM_URL   = `${API}/api/admin/soc/stream`;
export const responderCommand = (b) => call('/api/admin/responder/command',
                                            { method: 'POST', body: b });

/** Severity -> how it should read. Highest first is the point of the page. */
export const severityTone = {
  critical: 'bg-red-50 text-red-800 ring-red-600/20',
  high:     'bg-orange-50 text-orange-800 ring-orange-600/20',
  medium:   'bg-amber-50 text-amber-800 ring-amber-600/20',
  low:      'bg-sky-50 text-sky-800 ring-sky-600/20',
  info:     'bg-gray-100 text-gray-600 ring-gray-500/20',
};

/** Plain-English names for audit kinds, so the page is readable by a human. */
export const kindLabel = {
  'auth.login_failed':        'Failed sign-in',
  'auth.credential_stuffing': 'Credential stuffing',
  'auth.session_revoked':     'Session revoked',
  'auth.refresh_reuse':       'Refresh token reused',
  'authz.denied':             'Access denied',
  'order.rejected':           'Order rejected',
  'order.stale_quote':        'Stale quote',
  'order.after_close':        'Order after close',
  'order.flood':              'Order flood',
  'abuse.wash_trade':         'Wash trade',
  'abuse.sock_puppet':        'Sock puppet',
  'apikey.rate_limited':      'API key rate limited',
  'wallet.tamper_attempt':    'Wallet tamper attempt',
  'responder.action':         'Responder action',
  'competition.join':         'Competition entry',
};
