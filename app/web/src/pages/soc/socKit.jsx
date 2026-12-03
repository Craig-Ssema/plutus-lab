import React from 'react';

// The SOC page, first page built in the v3 design (canvas row "v3", board V3Admin): Terminal
// (dark) / Light, IBM Plex Sans + Condensed + Mono, gold only for the brand, gain/loss colours
// reserved for money.

// Theme, fonts and colours now live in the shared v3 module.
import { THEMES, FONT_HREF, SANS, COND, MONO } from '@/v3/theme';
export { THEMES, FONT_HREF, SANS, COND, MONO };

export const RULES = {
  R1: 'DMZ host reached for the database, then a DB login failed',
  R2: 'Port scan',
  R3: 'Direct Postgres attempt from outside the APP tier',
  R4: 'Credential stuffing',
  R5: 'Dormant account suddenly active',
  R6: "Request for another user's data",
  R7: 'Leaderboard abuse',
};

export const hhmmss = (ts) => (ts ? new Date(ts * 1000).toLocaleTimeString([], { hour12: false }) : '—');
export const secs = (v, d = 2) => (v == null || Number.isNaN(v) ? '—' : `${Number(v).toFixed(d)} s`);
export const ago = (ts, now) => {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round(now - ts));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
};
export const rate = (bps) => {
  if (bps == null) return '—';
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mb/s`;
  if (bps >= 1e3) return `${(bps / 1e3).toFixed(1)} kb/s`;
  return `${Math.round(bps)} b/s`;
};

export function sevStyle(sev, t) {
  if (sev === 'critical') return { color: t.loss, fontWeight: 700 };
  if (sev === 'high') return { color: t.ink, fontWeight: 600 };
  return { color: t.mute, fontWeight: 400 };
}

/** Sources an incident was seen by, in plain words. */
export function seenBy(inc) {
  const m = { net: 'Network', app: 'App', fw1: 'FW1' };
  const s = (inc.sources || []).map((x) => m[x] || (String(x).startsWith('db') ? 'DB' : x));
  return [...new Set(s)].join(' + ') || '—';
}

/** Tiny line chart: values -> one polyline, no axes (the number beside it is the reading). */
export function Spark({ values, width = 160, height = 28, color, label }) {
  const v = (values || []).filter((x) => x != null);
  if (v.length < 2) {
    return <svg width={width} height={height} role="img" aria-label={`${label}: not enough data yet`} />;
  }
  const max = Math.max(...v, 1);
  const step = width / (v.length - 1);
  const pts = v.map((x, i) => `${(i * step).toFixed(1)},${(height - 2 - (x / max) * (height - 4)).toFixed(1)}`).join(' ');
  return (
    <svg width={width} height={height} role="img" aria-label={`${label}: last ${v.length} readings`}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/** Half-circle gauge for time to contain. Scale 0-30 s; past 30 s it pins. */
export function Gauge({ seconds, running, t, max = 30 }) {
  const frac = seconds == null ? 0 : Math.min(seconds / max, 1);
  const R = 86, cx = 110, cy = 104;               // R + label offset must stay inside the 220 px box
  const pt = (f) => {
    const a = Math.PI * (1 - f);
    return `${(cx + R * Math.cos(a)).toFixed(1)} ${(cy - R * Math.sin(a)).toFixed(1)}`;
  };
  const track = `M ${pt(0)} A ${R} ${R} 0 0 1 ${pt(1)}`;
  const fill = frac > 0.001 ? `M ${pt(0)} A ${R} ${R} 0 0 1 ${pt(frac)}` : null;
  return (
    <svg width="220" height="120" viewBox="0 0 220 120" role="img"
         aria-label={seconds == null ? 'Time to contain: idle'
           : `Time to contain ${seconds.toFixed(1)} seconds${running ? ', still running' : ''}`}>
      <path d={track} fill="none" stroke={t.line} strokeWidth="10" />
      {fill && <path d={fill} fill="none" stroke={running ? t.brand : t.ink} strokeWidth="10" />}
      {[0, 10, 20, 30].map((s) => {
        const a = Math.PI * (1 - s / max);
        return (
          <text key={s} x={cx + (R + 13) * Math.cos(a)} y={cy - (R + 13) * Math.sin(a) + 4} fontSize="10"
                textAnchor="middle" fill={t.mute} fontFamily={MONO}>{s}</text>
        );
      })}
    </svg>
  );
}
