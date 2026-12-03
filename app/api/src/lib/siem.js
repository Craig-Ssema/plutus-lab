// Sends security events to the monitoring host as syslog over UDP.
// Fire and forget: it never waits and never throws, so monitoring can't slow down or break a request.

import dgram from 'node:dgram';
import os from 'node:os';
import { config } from './config.js';

const FACILITY = 10;           // security/authorization messages (RFC 5424)
// The app's own severity scale (app/db/migrations/005: info|low|medium|high|critical)
// mapped onto syslog levels. Unknown values fall back to informational.
const SEV = { info: 6, low: 5, medium: 4, high: 3, critical: 2 };
const HOST = os.hostname();    // api-01
const APP = 'plutus-api';

let sock = null;
function socket() {
  if (!sock) {
    sock = dgram.createSocket('udp4');
    // An error on an unconnected UDP socket (e.g. ICMP port-unreachable)
    // surfaces here; without a handler Node would throw it uncaught.
    sock.on('error', (e) => console.error('[siem] socket error: %s', e.message));
    sock.unref();              // never keep the process alive for this
  }
  return sock;
}

// RFC 5424: <PRI>1 TIMESTAMP HOST APP PROCID MSGID STRUCTURED-DATA MSG
function frame(kind, severity, fields) {
  const pri = FACILITY * 8 + (SEV[severity] ?? 6);
  const ts = new Date().toISOString();
  // structured data: one SD-ELEMENT carrying the event fields, values escaped.
  const esc = (v) => String(v).replace(/[\\\]"]/g, (c) => '\\' + c);
  const sd = Object.entries(fields)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(' ');
  const structured = sd ? `[plutus@47110 ${sd}]` : '-';
  return `<${pri}>1 ${ts} ${HOST} ${APP} ${process.pid} ${kind} ${structured} ${kind}`;
}

/**
 * Ship one security event. Never throws, never awaited, never blocks.
 * `fields` is the flat set the correlator keys on: user, subject, ip, etc.
 */
export function ship(kind, severity = 'info', fields = {}) {
  if (!config.siem.enabled) return;
  try {
    const msg = Buffer.from(frame(kind, severity, fields), 'utf8');
    socket().send(msg, config.siem.port, config.siem.host, (err) => {
      if (err) console.error('[siem] send failed for %s: %s', kind, err.message);
    });
  } catch (err) {
    console.error('[siem] ship failed for %s: %s', kind, err.message);
  }
}
