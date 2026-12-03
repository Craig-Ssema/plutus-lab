import React, { useEffect, useRef, useState } from 'react';
import { Helmet } from 'react-helmet';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { useAccessibility } from '@/contexts/AccessibilityContext';
import { supabase } from '@/lib/customSupabaseClient';
import NotificationCenter from '@/components/NotificationCenter';
import { getUnreadCount } from '@/services/notificationService';
import { FONT_HREF, SANS, MONO, SERIF, useV3Mode, money } from './theme';
import { equity as fetchEquity, get as getApi } from './api';
import './display';   // applies the Settings -> Display choices on every v3 page

// The v3 shared frame (canvas "Plutus UI directions", rows 4-6).

const NAV = [
  { to: '/markets', label: 'Markets' },
  { to: '/trade', label: 'Trade' },
  { to: '/dashboard', label: 'Portfolio' },
  { to: '/compete', label: 'Compete' },
  { to: '/hub', label: 'Hub' },
];
const TABS = NAV;      // the phone board's tabs
// Signed out (boards V3Welcome / V3SignIn): what a visitor can look at.
const GUEST_NAV = [
  { to: '/markets', label: 'Markets' },
  { to: '/compete', label: 'Compete' },
  { to: '/learn', label: 'Learn' },
  { to: '/news', label: 'News' },
];
const TICKER = ['BTC', 'ETH', 'SOL', 'AAPL', 'NVDA', 'TSLA'];
const PHONE = '(max-width: 760px)';

// The signed-in user's picture, kept across page changes so each page does
// not fetch it again. Settings updates it through the 'plutus:avatar' event.
const PIC = { user: null, url: null };

function initials(u) {
  const s = (u?.full_name || u?.username || '?').trim();
  const parts = s.split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || '?';
}

function useOutside(ref, onOut) {
  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) onOut(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [ref, onOut]);
}

function useNarrow() {
  const [n, setN] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE).matches);
  useEffect(() => {
    const m = window.matchMedia(PHONE);
    const on = () => setN(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return n;
}

/**
 * The price tape: one row that scrolls left forever, like the ticker on an
 * exchange building. The list is drawn twice and the row moves by exactly one
 * copy's width, so the loop has no seam. Hover or keyboard focus pauses it.
 * It stands still (and wraps) for "reduce motion" and Plutus's seizure-safe mode.
 */
function Tape({ tick, t, still, phone = false }) {
  if (!tick.length) return <div style={{ height: 33, borderBottom: `1px solid ${t.line}` }} />;
  const item = (a, i, hidden) => {
    const ch = Number(a.change_24h_percent);
    return (
      <span key={`${hidden ? 'b' : 'a'}${i}`} aria-hidden={hidden || undefined} style={{ whiteSpace: 'nowrap', paddingRight: 28 }}>
        <span style={{ color: t.ink }}>{a.symbol}</span> {money(a.price)}{' '}
        {!Number.isNaN(ch) && <span style={{ color: ch >= 0 ? t.gain : t.loss }}>{ch >= 0 ? '▲' : '▼'} {Math.abs(ch).toFixed(2)}%</span>}
      </span>
    );
  };
  const base = { borderBottom: `1px solid ${t.line}`, fontFamily: MONO, fontSize: 12, color: t.mute,
                 padding: phone ? '7px 0' : '8px 0', margin: phone ? 0 : undefined };
  if (still) {
    return <div style={{ ...base, display: 'flex', flexWrap: 'wrap', gap: '6px 0', padding: phone ? '7px 16px' : '8px 0' }}
                aria-label="Prices">{tick.map((a, i) => item(a, i, false))}</div>;
  }
  // ~45 px per second whatever the number of assets (each entry is roughly 200 px wide)
  const secs = Math.max(20, Math.round(tick.length * 200 / 45));
  return (
    <div className="v3-tape" style={{ ...base, overflow: 'hidden' }} aria-label="Prices" tabIndex={0}>
      <style>{`
        @keyframes v3-tape { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        .v3-tape-row { display: inline-flex; animation: v3-tape ${secs}s linear infinite; will-change: transform; }
        .v3-tape:hover .v3-tape-row, .v3-tape:focus-within .v3-tape-row { animation-play-state: paused; }
      `}</style>
      <div className="v3-tape-row">
        {tick.map((a, i) => item(a, i, false))}
        {tick.map((a, i) => item(a, i, true))}
      </div>
    </div>
  );
}

function useStill() {
  const q = '(prefers-reduced-motion: reduce)';
  const [s, setS] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setS(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return s;
}

export default function V3Frame({ children, title }) {
  const [mode, setMode, t] = useV3Mode();
  const narrow = useNarrow();
  const { seizureSafe } = useAccessibility();
  const still = useStill() || !!seizureSafe;
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [notif, setNotif] = useState(false);
  const [unread, setUnread] = useState(0);
  const [eq, setEq] = useState(null);
  const [tick, setTick] = useState([]);
  // Profile picture in the header: from the signed-in user, refreshed when
  // Settings uploads or removes one ('plutus:avatar').
  const [pic, setPic] = useState(() => (PIC.user === user?.id ? PIC.url : null));
  useEffect(() => {
    let alive = true;
    if (!user?.id) { setPic(null); return undefined; }
    if (PIC.user === user.id) setPic(PIC.url);
    else getApi('/api/me').then(({ data }) => {
      if (!alive || !data) return;
      PIC.user = user.id; PIC.url = data.avatar_url || null; setPic(PIC.url);
    });
    const on = (e) => { PIC.user = user.id; PIC.url = e.detail || null; setPic(PIC.url); };
    window.addEventListener('plutus:avatar', on);
    return () => { alive = false; window.removeEventListener('plutus:avatar', on); };
  }, [user?.id]);
  const menuRef = useRef(null);
  useOutside(menuRef, () => setMenu(false));

  useEffect(() => {
    const u = () => setUnread(getUnreadCount());
    u();
    window.addEventListener('plutusNotification', u);
    const id = setInterval(u, 5000);
    return () => { window.removeEventListener('plutusNotification', u); clearInterval(id); };
  }, []);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [{ data: e }, { data: a }] = await Promise.all([
        user ? fetchEquity() : Promise.resolve({ data: null }),
        supabase.from('assets').select('symbol,price,change_24h_percent').limit(40),
      ]);
      if (!alive) return;
      if (e) setEq(e.equity);
      // the tape: the familiar names first, then everything else the lab prices
      if (a) setTick([...TICKER.map((s) => a.find((x) => x.symbol === s)).filter(Boolean),
                      ...a.filter((x) => !TICKER.includes(x.symbol)).sort((p, q) => p.symbol.localeCompare(q.symbol))]);
    };
    load();
    const id = setInterval(load, 30000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  const out = async () => { setMenu(false); await signOut(); navigate('/'); };

  const seg = (on) => ({ background: on ? t.btnBg : 'transparent', color: on ? t.btnFg : t.mute, border: 0,
    padding: narrow ? '4px 9px' : '6px 12px', font: `12px ${SANS}`, minHeight: 32, cursor: 'pointer' });
  const item = { display: 'block', padding: '12px 14px', textDecoration: 'none', color: t.ink };
  const close = () => setMenu(false);

  const modeSwitch = (
    <div role="group" aria-label="Display mode" style={{ display: 'flex', border: `1px solid ${t.line}`, borderRadius: 4, overflow: 'hidden' }}>
      <button type="button" aria-pressed={mode === 'light'} style={seg(mode === 'light')} onClick={() => setMode('light')}>Light</button>
      <button type="button" aria-pressed={mode === 'dark'} style={seg(mode === 'dark')} onClick={() => setMode('dark')}>Terminal</button>
    </div>
  );

  const bell = (
    <button type="button" onClick={() => setNotif(true)} aria-label={`Notifications, ${unread} new`}
            style={{ position: 'relative', background: 'none', border: 0, color: t.ink, width: 40, height: 40, cursor: 'pointer' }}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {unread > 0 && (
        <span style={{ position: 'absolute', top: 4, right: 3, background: t.brand, color: '#111317', borderRadius: 8,
                       padding: '0 5px', font: `600 10px ${MONO}` }}>{unread > 99 ? '99+' : unread}</span>
      )}
    </button>
  );

  const account = (
    <div ref={menuRef} style={{ position: 'relative' }}>
      <button type="button" onClick={() => setMenu(!menu)} aria-label="Account menu" aria-expanded={menu}
              style={{ width: narrow ? 34 : 36, height: narrow ? 34 : 36, borderRadius: '50%', background: t.ink, color: t.btnFg, border: 0, padding: 0,
                       overflow: 'hidden', font: `600 ${narrow ? 12 : 13}px ${SANS}`, cursor: 'pointer' }}>
        {pic ? <img src={pic} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={() => setPic(null)} /> : initials(user)}
      </button>
      {menu && (
        <div role="menu" style={{ position: 'absolute', right: 0, top: narrow ? 42 : 44, zIndex: 60, minWidth: 240, background: t.surface,
                                  border: `1px solid ${t.ink}`, borderRadius: 6, padding: '6px 0', boxShadow: '0 8px 24px rgba(0,0,0,0.14)' }}>
          <div style={{ padding: '8px 14px 10px', borderBottom: `1px solid ${t.rule}` }}>
            <div style={{ fontWeight: 600 }}>{user?.full_name || user?.username}</div>
            {user?.username && <div style={{ fontSize: 12, color: t.mute }}>@{user.username}</div>}
            {narrow && eq != null && <div style={{ fontSize: 12, color: t.mute, marginTop: 4 }}>Equity <span style={{ fontFamily: MONO, color: t.ink }}>${money(eq)}</span></div>}
          </div>
          <Link role="menuitem" to="/profile" style={item} onClick={close}>Your profile</Link>
          <Link role="menuitem" to="/settings" style={item} onClick={close}>Settings and security</Link>
          {user?.is_admin && <>
            <Link role="menuitem" to="/admin/security" style={item} onClick={close}>Security console <span style={{ fontSize: 12, color: t.mute }}>(admins)</span></Link>
            <Link role="menuitem" to="/admin/soc" style={item} onClick={close}>Security operations <span style={{ fontSize: 12, color: t.mute }}>(admins)</span></Link>
          </>}
          <div style={{ borderTop: `1px solid ${t.rule}`, margin: '6px 0' }} />
          <button type="button" role="menuitem" onClick={() => { close(); navigate('/settings#display'); }}
                  style={{ ...item, width: '100%', textAlign: 'left', background: 'none', border: 0, font: `14px ${SANS}`, cursor: 'pointer' }}>Accessibility</button>
          <Link role="menuitem" to="/learn" style={item} onClick={close}>Learn (guides)</Link>
          <Link role="menuitem" to="/support" style={item} onClick={close}>Contact support</Link>
          <div style={{ borderTop: `1px solid ${t.rule}`, margin: '6px 0' }} />
          <button type="button" role="menuitem" onClick={out}
                  style={{ ...item, width: '100%', textAlign: 'left', background: 'none', border: 0, font: `14px ${SANS}`, color: t.mute, cursor: 'pointer' }}>Sign out</button>
        </div>
      )}
    </div>
  );

  const nav = user ? NAV : GUEST_NAV;
  const tabs = user ? TABS : [...GUEST_NAV, { to: '/signin', label: 'Sign in' }];
  const guestButtons = (
    <>
      <Link to="/signin" style={{ padding: narrow ? '6px 8px' : '9px 14px', textDecoration: 'none', fontWeight: 600, color: t.ink, fontSize: narrow ? 13 : 14 }}>Sign in</Link>
      {!narrow && <Link to="/signup" style={{ padding: '9px 16px', textDecoration: 'none', fontWeight: 600, background: t.btnBg, color: t.btnFg, borderRadius: 4 }}>Create account</Link>}
    </>
  );

  const mark = (size) => (
    <Link to={user ? '/dashboard' : '/'} aria-label="Plutus home"
          style={{ display: 'flex', alignItems: 'center', gap: size === 'sm' ? 8 : 9, textDecoration: 'none', color: t.ink, paddingBottom: size === 'sm' ? 0 : 10 }}>
      <span aria-hidden="true" style={{ width: size === 'sm' ? 12 : 14, height: size === 'sm' ? 12 : 14, background: t.brand, display: 'block' }} />
      <span style={{ fontFamily: SERIF, fontWeight: 500, fontSize: size === 'sm' ? 24 : 30, lineHeight: 1 }}>Plutus</span>
    </Link>
  );

  return (
    <div style={{ minHeight: '100vh', background: t.bg, color: t.ink, fontFamily: SANS, fontSize: 14, colorScheme: mode,
                  paddingBottom: narrow ? 'calc(72px + env(safe-area-inset-bottom))' : 0 }}>
      <Helmet>
        {title && <title>{`${title} - Plutus`}</title>}
        <link rel="stylesheet" href={FONT_HREF} />
      </Helmet>

      {narrow ? (
        <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px 10px', borderBottom: `2px solid ${t.ink}` }}>
          {mark('sm')}
          <span style={{ marginLeft: 'auto' }} />
          {modeSwitch}
          {user ? <>{bell}{account}</> : guestButtons}
        </header>
      ) : (
        <div style={{ maxWidth: 1360, margin: '0 auto', padding: '0 clamp(16px, 3vw, 32px)' }}>
          <header style={{ display: 'flex', alignItems: 'flex-end', gap: '12px 32px', paddingTop: 16,
                           borderBottom: `2px solid ${t.ink}`, flexWrap: 'wrap' }}>
            {mark('lg')}
            <nav aria-label="Main" style={{ display: 'flex', gap: 24 }}>
              {nav.map((n) => (
                <NavLink key={n.to} to={n.to}
                  style={({ isActive }) => ({ color: isActive ? t.ink : t.mute, fontWeight: isActive ? 600 : 400, textDecoration: 'none',
                    padding: '6px 0 12px', whiteSpace: 'nowrap', borderBottom: `3px solid ${isActive ? t.brand : 'transparent'}` })}>
                  {n.label}
                </NavLink>
              ))}
            </nav>
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 18, paddingBottom: 10, flexWrap: 'wrap' }}>
              {modeSwitch}
              {eq != null && (
                <span style={{ fontSize: 13, color: t.mute }}>Equity <span style={{ fontFamily: MONO, color: t.ink }}>${money(eq)}</span></span>
              )}
              {user ? <>{bell}{account}</> : guestButtons}
            </div>
          </header>
          <Tape tick={tick} t={t} still={still} />
        </div>
      )}
      {narrow && <Tape tick={tick} t={t} still={still} phone />}

      <main style={narrow ? { padding: '0 16px' } : { maxWidth: 1360, margin: '0 auto', padding: '0 clamp(16px, 3vw, 32px)' }}>
        {children({ t, mode, narrow })}
      </main>

      {narrow && (
        <nav aria-label="Main" style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 40, display: 'grid',
                                         gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))`, background: t.surface,
                                         borderTop: `1px solid ${t.line}`, padding: '6px 0 calc(12px + env(safe-area-inset-bottom))' }}>
          {tabs.map((n) => (
            <NavLink key={n.to} to={n.to}
              style={({ isActive }) => ({ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '6px 0',
                textDecoration: 'none', fontSize: 11, fontWeight: isActive ? 600 : 400, color: isActive ? t.ink : t.mute, minHeight: 44 })}>
              {({ isActive }) => <>
                <span aria-hidden="true" style={{ width: 22, height: 3, background: isActive ? t.brand : t.line }} />
                {n.label}
              </>}
            </NavLink>
          ))}
        </nav>
      )}

      {user && <NotificationCenter isOpen={notif} onClose={() => setNotif(false)} />}
    </div>
  );
}
