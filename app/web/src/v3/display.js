// Display and accessibility choices for v3 pages, per device (Settings -> Display and
// accessibility). v3 pages size text in px, so "larger text" scales the whole page rather than the
// root font size, which they ignore.
const KEY = 'plutus_v3_display';
const DEFAULTS = { large: false, contrast: false, motion: false };

export function getDisplay() {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) || '{}')) }; } catch { return { ...DEFAULTS }; }
}

export function applyDisplay(p = getDisplay()) {
  const root = document.documentElement;
  if (!document.getElementById('v3-display-css')) {
    const s = document.createElement('style');
    s.id = 'v3-display-css';
    s.textContent = `
      html.v3-reduce-motion *, html.v3-reduce-motion *::before, html.v3-reduce-motion *::after {
        animation-duration: 0.001ms !important; animation-iteration-count: 1 !important;
        transition-duration: 0.001ms !important; scroll-behavior: auto !important; }
      html.v3-contrast body { filter: contrast(1.25); }`;
    document.head.appendChild(s);
  }
  root.style.zoom = p.large ? '1.125' : '';
  root.classList.toggle('v3-contrast', !!p.contrast);
  root.classList.toggle('v3-reduce-motion', !!p.motion);
}

export function setDisplay(p) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private mode: applies for this visit only */ }
  applyDisplay(p);
}

// Apply as soon as any v3 page loads.
if (typeof document !== 'undefined') { try { applyDisplay(); } catch { /* ignore */ } }
