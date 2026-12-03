// Login throttling. Repeated failures block the source address and slow the account down,
// but never lock the account, so nobody can lock a user out just by knowing their email.

import { audit, AUDIT } from './audit.js';

const IP_WINDOW_MS      = 15 * 60 * 1000;  // 15 minutes
const IP_MAX_FAILURES   = 10;              // per window, then blocked
const IP_BLOCK_MS       = 15 * 60 * 1000;

const ACCT_WINDOW_MS    = 15 * 60 * 1000;
const ACCT_DELAY_AFTER  = 3;               // failures before delay kicks in
const ACCT_MAX_DELAY_MS = 4000;

// Distinct accounts one address may touch before it looks like stuffing
// rather than someone fumbling their own password.
const STUFFING_ACCOUNTS = 5;

const byIp      = new Map();   // ip   -> { fails: [ts], blockedUntil, emails:Set }
const byAccount = new Map();   // email-> { fails: [ts] }

const now = () => Date.now();
const prune = (arr, windowMs) => arr.filter((t) => now() - t < windowMs);

/** Housekeeping so a long-running process does not grow without bound. */
function sweep() {
  for (const [ip, e] of byIp) {
    e.fails = prune(e.fails, IP_WINDOW_MS);
    if (!e.fails.length && (!e.blockedUntil || e.blockedUntil < now())) byIp.delete(ip);
  }
  for (const [acct, e] of byAccount) {
    e.fails = prune(e.fails, ACCT_WINDOW_MS);
    if (!e.fails.length && !(e.hardenUntil > now())) byAccount.delete(acct);
  }
}
const sweeper = setInterval(sweep, 60_000);
if (sweeper.unref) sweeper.unref();

/**
 * Called BEFORE a password is checked.
 * Returns { allowed, retryAfterSec, delayMs }.
 */
export function checkLoginAllowed({ ip, email }) {
  const ipEntry = byIp.get(ip);
  if (ipEntry?.blockedUntil && ipEntry.blockedUntil > now()) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((ipEntry.blockedUntil - now()) / 1000),
      delayMs: 0,
    };
  }

  // Per-account: a delay that grows with recent failures, capped.
  const acct = byAccount.get((email || '').toLowerCase());
  const n = acct ? prune(acct.fails, ACCT_WINDOW_MS).length : 0;
  const over = Math.max(0, n - ACCT_DELAY_AFTER);
  // A hardened account responder, R4) always gets the maximum delay -
  // slower for everyone, unreachable for no one.
  const delayMs = acct?.hardenUntil > now() ? ACCT_MAX_DELAY_MS : Math.min(ACCT_MAX_DELAY_MS, over * 500);

  return { allowed: true, retryAfterSec: 0, delayMs };
}

/** Called after a FAILED login. */
export async function recordFailure({ ip, email, req }) {
  const key = (email || '').toLowerCase();

  const e = byIp.get(ip) || { fails: [], blockedUntil: 0, emails: new Set() };
  e.fails = prune(e.fails, IP_WINDOW_MS);
  e.fails.push(now());
  if (key) e.emails.add(key);

  if (e.fails.length >= IP_MAX_FAILURES && e.blockedUntil < now()) {
    e.blockedUntil = now() + IP_BLOCK_MS;
    await audit(AUDIT.LOGIN_FAILED, {
      severity: 'high', ip, subject: `ip:${ip}`,
      detail: { action: 'ip_blocked', failures: e.fails.length,
                window_minutes: IP_WINDOW_MS / 60000 },
    });
  }

  // Many DIFFERENT accounts from one address is credential stuffing, which is a different thing from
  // one person mistyping their own password, so it gets its own event.
  if (e.emails.size >= STUFFING_ACCOUNTS) {
    await audit(AUDIT.CREDENTIAL_STUFFING, {
      severity: 'high', ip, subject: `ip:${ip}`,
      detail: { distinct_accounts: e.emails.size, failures: e.fails.length },
    });
    e.emails.clear();   // so it fires per burst, not per request afterwards
  }
  byIp.set(ip, e);

  if (key) {
    const a = byAccount.get(key) || { fails: [] };
    a.fails = prune(a.fails, ACCT_WINDOW_MS);
    a.fails.push(now());
    byAccount.set(key, a);
  }
}

/** Called after a SUCCESSFUL login: clears that account's delay. */
export function recordSuccess({ email }) {
  // The IP counter is deliberately NOT cleared.
  const key = (email || '').toLowerCase();
  const a = byAccount.get(key);
  if (a?.hardenUntil > now()) a.fails = [];
  else byAccount.delete(key);
}

// Containment (called only by /internal/contain, i.e. the responder).

/** Stop logins from one address for ms. Returns the read-back state. */
export function blockLoginIp(ip, ms) {
  const e = byIp.get(ip) || { fails: [], blockedUntil: 0, emails: new Set() };
  e.blockedUntil = Math.max(e.blockedUntil || 0, now() + ms);
  byIp.set(ip, e);
  return loginIpState(ip);
}

/** Lift a login block early (an analyst found innocent users behind
 *  the address). Clears the failure count too, so the block does not snap
 *  straight back on the next mistyped password. */
export function releaseLoginIp(ip) {
  const e = byIp.get(ip);
  if (e) { e.blockedUntil = 0; e.fails = []; e.emails = new Set(); }
  return loginIpState(ip);
}

export function loginIpState(ip) {
  const until = byIp.get(ip)?.blockedUntil || 0;
  return { ip, blocked: until > now(), blocked_until: until > now() ? new Date(until).toISOString() : null };
}

/** Maximum login delay on one account for ms (never a lock). */
export function hardenAccount(email, ms) {
  const key = (email || '').toLowerCase();
  const a = byAccount.get(key) || { fails: [] };
  a.hardenUntil = Math.max(a.hardenUntil || 0, now() + ms);
  byAccount.set(key, a);
  return accountState(key);
}

export function accountState(email) {
  const until = byAccount.get((email || '').toLowerCase())?.hardenUntil || 0;
  return { email: (email || '').toLowerCase(), hardened: until > now(),
           delay_ms: until > now() ? ACCT_MAX_DELAY_MS : null,
           hardened_until: until > now() ? new Date(until).toISOString() : null };
}

export const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** Test/inspection helper. */
export function _state() {
  return { ips: byIp.size, accounts: byAccount.size };
}
