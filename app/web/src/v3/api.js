import { getAccessToken } from '@/lib/labClient';

// Small fetch helper for v3 pages: same-origin (nginx proxies /api to api-01),
// bearer token, { data, error } like the other services.
const API = import.meta.env?.VITE_LAB_API || '';

export async function get(path) {
  const headers = {};
  const t = getAccessToken();
  if (t) headers.authorization = `Bearer ${t}`;
  try {
    const res = await fetch(`${API}${path}`, { headers });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) return { data: null, error: { status: res.status, message: data?.error || `HTTP ${res.status}` } };
    return { data, error: null };
  } catch (e) {
    return { data: null, error: { status: 0, message: e.message } };
  }
}

/** POST / PATCH / DELETE with a JSON body; same { data, error } shape. */
export async function send(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  const t = getAccessToken();
  if (t) headers.authorization = `Bearer ${t}`;
  try {
    const res = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) return { data: null, error: { status: res.status, ...(data || {}), message: data?.error || `HTTP ${res.status}` } };
    return { data, error: null };
  } catch (e) {
    return { data: null, error: { status: 0, message: e.message } };
  }
}

/**
 * Upload a picture or GIF (png, jpg, gif, webp; 5 MB max). bucket 'avatars'
 * also makes it your profile picture; 'media' is for posts and DMs. The
 * server sends back the url to attach.
 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export async function uploadImage(file, bucket = 'media') {
  if (!file) return { data: null, error: { message: 'no_file' } };
  if (file.size > MAX_IMAGE_BYTES) return { data: null, error: { message: 'too_big' } };
  const headers = { 'content-type': file.type || 'application/octet-stream' };
  const t = getAccessToken();
  if (t) headers.authorization = `Bearer ${t}`;
  try {
    const res = await fetch(`${API}/api/storage/${bucket}/upload`, { method: 'POST', headers, body: file });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) return { data: null, error: { status: res.status, message: res.status === 413 ? 'too_big' : data?.error || `HTTP ${res.status}` } };
    return { data, error: null };
  } catch (e) {
    return { data: null, error: { status: 0, message: e.message } };
  }
}
export const IMAGE_ERR = {
  too_big: 'That file is over 5 MB. Try a smaller picture or a shorter GIF.',
  not_an_image: 'Only PNG, JPG, GIF and WebP pictures can be added.',
  upload_limit: 'You have added a lot of pictures this hour. Try again later.',
};

export const equity = () => get('/api/me/equity');

export const portfolio = () => get('/api/me/portfolio');
export const performance = () => get('/api/me/performance');
export const myCompetitions = () => get('/api/me/competitions');
