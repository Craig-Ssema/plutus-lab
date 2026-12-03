import { useEffect, useState } from 'react';

// The v3 design system (canvas rows 4-6, "Terminal / Light"), shared by every page that has moved
// to it.

export const THEMES = {
  light: { bg: '#EEF0F2', surface: '#FFFFFF', ink: '#111317', mute: '#5B616B', line: '#D3D8DE', rule: '#E1E5EA',
           gain: '#1F5FBF', loss: '#C8352B', brand: '#C9962A', pick: '#F5EBD5', chip: '#E6E9ED',
           btnBg: '#111317', btnFg: '#FFFFFF', soft: '#B9BFC7' },
  dark:  { bg: '#0E1013', surface: '#15181C', ink: '#E9E7E2', mute: '#9AA0A8', line: '#2A2F36', rule: '#1E2227',
           gain: '#6EA8F0', loss: '#F2645A', brand: '#F2B33D', pick: '#2B2414', chip: '#1E2227',
           btnBg: '#E9E7E2', btnFg: '#0E1013', soft: '#4A4F57' },
};

export const FONT_HREF = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600'
  + '&family=IBM+Plex+Sans+Condensed:wght@500;600;700&family=IBM+Plex+Sans:wght@400;500;600'
  + '&family=Newsreader:opsz,wght@6..72,500&display=swap';
export const SANS = "'IBM Plex Sans', system-ui, sans-serif";
export const COND = "'IBM Plex Sans Condensed', 'IBM Plex Sans', sans-serif";
export const MONO = "'IBM Plex Mono', ui-monospace, monospace";
export const SERIF = "'Newsreader', Georgia, serif";

// One Light/Terminal choice for all v3 pages.
const KEY = 'plutus_v3_mode';
const EVT = 'plutus-v3-mode';

function read() {
  try {
    const v = localStorage.getItem(KEY) || localStorage.getItem('plutus_soc_mode');   // SOC page's older key
    if (v === 'light' || v === 'dark') return v;
  } catch { /* private mode */ }
  return 'dark';
}

export function useV3Mode() {
  const [mode, setModeState] = useState(read);
  useEffect(() => {
    const on = (e) => setModeState(e.detail);
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  const setMode = (m) => {
    try { localStorage.setItem(KEY, m); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent(EVT, { detail: m }));
  };
  return [mode, setMode, THEMES[mode] || THEMES.dark];
}

export const money = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? '—'
  : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
