// Competition API calls (list, join, leaderboard, orders).

import { getAccessToken } from '@/lib/labClient';

const API = import.meta.env?.VITE_LAB_API || '';

async function call(path, { method = 'GET', body } = {}) {
  const headers = { 'content-type': 'application/json' };
  // Read the token through the shim rather than keeping a second copy: it
  // rotates on refresh, and a stale duplicate would 401 at random.
  const t = getAccessToken();
  if (t) headers.authorization = `Bearer ${t}`;

  const res = await fetch(`${API}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });

  let data = null;
  try { data = await res.json(); } catch { /* 204, or an HTML error page */ }

  if (!res.ok) return { data: null, error: { status: res.status, ...(data || {}) } };
  return { data, error: null };
}

export const listCompetitions   = ()   => call('/api/competitions');
export const getPot             = (id) => call(`/api/competitions/${id}/pot`);
export const getPayouts         = (id) => call(`/api/competitions/${id}/payouts`);
export const getCredits         = ()   => call('/api/me/credits');
export const getLeaderboard     = (id) => call(`/api/competitions/${id}/leaderboard`);
export const getMyEntry         = (id) => call(`/api/competitions/${id}/me`);
export const joinCompetition    = (id) => call(`/api/competitions/${id}/join`, { method: 'POST', body: {} });

export const placeCompetitionOrder = (id, { symbol, side, quantity }) =>
  // Note what is NOT sent: price, fill_price, price_source.
  call(`/api/competitions/${id}/orders`, { method: 'POST', body: { symbol, side, quantity } });

// ---- formats (010) ---------------------------------------------------------
export const getCompetition  = (id)          => call(`/api/competitions/${id}`);
export const getRace         = (id, top = 5) => call(`/api/competitions/${id}/race?top=${top}`);
export const getQuotes       = (id)          => call(`/api/competitions/${id}/quotes`);
export const getReplayChart  = (id, symbol)  => call(`/api/competitions/${id}/chart/${symbol}`);
export const createDuel      = ({ opponent, hours }) =>
  call('/api/duels', { method: 'POST', body: { opponent, hours } });

/** Format -> label, one-line pitch and accent, used by the list and detail. */
export function formatMeta(f) {
  switch (f) {
    case 'SPRINT': return { label: 'Sprint',    blurb: 'Hours, not weeks',             tone: 'violet' };
    case 'DUEL':   return { label: 'Duel',      blurb: 'You against one other player', tone: 'rose'   };
    case 'REPLAY': return { label: 'Crash Cup', blurb: 'Trade a real past market',     tone: 'amber'  };
    default:       return { label: 'League',    blurb: 'The long game',                tone: 'blue'   };
  }
}

/** Competition status -> how it should read and look in the UI. */
export function statusMeta(s) {
  switch (s) {
    case 'OPEN':    return { label: 'Open for entries', tone: 'emerald' };
    case 'RUNNING': return { label: 'Live',             tone: 'blue'    };
    case 'CLOSED':  return { label: 'Finished',         tone: 'gray'    };
    default:        return { label: s || 'Unknown',     tone: 'gray'    };
  }
}
