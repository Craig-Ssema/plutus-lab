import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS } from '@/v3/theme';
import { get, send } from '@/v3/api';
import { useAuth } from '@/contexts/SupabaseAuthContext';

// Sign in / Create account (v3 board "V3SignIn") at /signin and /signup.

export default function AuthPage({ mode = 'in' }) {
  return <V3Frame title={mode === 'up' ? 'Create account' : 'Sign in'}>{({ t, narrow }) => <Auth t={t} phone={narrow} initial={mode} />}</V3Frame>;
}

function Auth({ t, phone, initial }) {
  const { signIn, signUp } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState(initial);
  // ?invite=CODE comes from the shared link; on the public link sign-up needs it.
  const [f, setF] = useState(() => ({ name: '', handle: '', email: '', password: '',
    invite: (new URLSearchParams(location.search).get('invite') || '').toUpperCase().slice(0, 24) }));
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(null);
  useEffect(() => { setTab(initial); setErr(null); }, [initial]);
  useEffect(() => {
    get('/api/competitions').then(({ data }) => data && setPlaying(data.filter((c) => c.status === 'RUNNING' && c.format !== 'DUEL').reduce((s, c) => s + (c.entrants || 0), 0)));
  }, []);
  const up = tab === 'up';
  const dest = location.state?.from || '/dashboard';
  const pick = (k) => { setTab(k); setErr(null); navigate(k === 'up' ? '/signup' : '/signin', { replace: true, state: location.state }); };

  const submit = async (e) => {
    e.preventDefault(); setErr(null);
    if (up) {
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(f.handle.replace(/^@/, ''))) { setErr('Handles are 3-32 letters, numbers, dots, dashes or underscores.'); return; }
      if (f.password.length < 10) { setErr('Use at least 10 characters. A short phrase works well.'); return; }
    }
    setBusy(true);
    const { error } = up
      ? await signUp(f.email.trim(), f.password, { data: { username: f.handle.replace(/^@/, '').trim(), invite: f.invite.trim() } })
      : await signIn(f.email.trim(), f.password);
    if (error) {
      setBusy(false);
      const code = error.error || error.message;
      setErr(up && code === 'invite_required' ? 'That invite code is not valid or has been used up. Check it with the person who sent it.'
        : up ? 'That email or handle is not available, or the details were not accepted. Try a different one.'
        : 'That email or username and password do not match.');
      return;
    }
    if (up && f.name.trim()) await send('PATCH', '/api/me', { full_name: f.name.trim().slice(0, 60) });
    navigate(dest, { replace: true });
  };

  const field = { border: `1px solid ${t.line}`, borderRadius: 4, padding: 11, font: `15px ${SANS}`, background: t.surface, color: t.ink, width: '100%', boxSizing: 'border-box' };
  const lab = { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13, color: t.mute };
  const tabBtn = (k, label) => (
    <button type="button" role="tab" aria-selected={tab === k} onClick={() => pick(k)}
            style={{ background: 'none', border: 0, borderBottom: `3px solid ${tab === k ? t.brand : 'transparent'}`, padding: '8px 0', font: `17px ${SANS}`,
                     fontWeight: tab === k ? 600 : 400, color: tab === k ? t.ink : t.mute, minHeight: 44, cursor: 'pointer' }}>{label}</button>
  );
  const fact = (a, b) => (
    <div style={{ display: 'flex', gap: 12, padding: '11px 0', borderTop: `1px solid ${t.rule}` }}><span style={{ flex: 1 }}>{a}</span><span style={{ fontFamily: MONO, color: t.mute }}>{b}</span></div>
  );

  return (
    <div style={{ display: 'flex', gap: 64, padding: phone ? '24px 0 96px' : '56px 0 80px', flexWrap: 'wrap', alignItems: 'flex-start', fontFamily: SANS, color: t.ink }}>
      <section style={{ flex: '1 1 380px', minWidth: 0, maxWidth: 460 }}>
        <div role="tablist" aria-label="Account" style={{ display: 'flex', gap: 24, borderBottom: `1px solid ${t.line}` }}>
          {tabBtn('in', 'Sign in')}{tabBtn('up', 'Create account')}
        </div>
        {location.state?.from && <p style={{ margin: '14px 0 0', fontSize: 14, color: t.mute }}>{up ? 'Create an account' : 'Sign in'} to continue.</p>}
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 22 }}>
          {up && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={lab}>Display name<input autoComplete="name" value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} style={field} /></label>
              <label style={lab}>Handle<input placeholder="@" autoComplete="username" value={f.handle} maxLength={33} onChange={(e) => setF({ ...f, handle: e.target.value })} style={{ ...field, fontFamily: MONO }} /></label>
            </div>
          )}
          <label style={lab}>{up ? 'Email' : 'Email or username'}
            <input type={up ? 'email' : 'text'} autoComplete={up ? 'email' : 'username'} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} style={field} /></label>
          <label style={lab}>Password
            <input type="password" autoComplete={up ? 'new-password' : 'current-password'} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} style={field} /></label>
          {up && <p style={{ margin: '-6px 0 0', fontSize: 13, color: t.mute }}>At least 10 characters. A phrase works well.</p>}
          {up && (
            <label style={lab}>Invite code
              <input value={f.invite} maxLength={24} autoComplete="off" spellCheck={false}
                     onChange={(e) => setF({ ...f, invite: e.target.value.toUpperCase() })} style={{ ...field, fontFamily: MONO, letterSpacing: '0.06em' }} />
              <span style={{ fontSize: 12 }}>Plutus is invite-only for now. The code is in the link you were sent.</span></label>
          )}
          <button type="submit" disabled={busy || !f.email || !f.password}
                  style={{ background: t.btnBg, color: t.btnFg, border: 0, borderRadius: 4, padding: 13, font: `600 15px ${SANS}`, minHeight: 48, cursor: 'pointer', opacity: busy || !f.email || !f.password ? 0.6 : 1 }}>
            {busy ? (up ? 'Creating' : 'Signing in') : up ? 'Create account' : 'Sign in'}</button>
          {err && <p role="alert" style={{ margin: 0, fontSize: 14, color: t.loss }}>{err}</p>}
          {!up && <p style={{ margin: 0, fontSize: 13, color: t.mute }}>Forgot your password? Resetting it by email is not available yet.</p>}
        </form>
      </section>
      <aside style={{ flex: '1 1 360px', minWidth: 0, paddingTop: 8 }}>
        <div style={{ fontFamily: COND, fontWeight: 700, fontSize: phone ? 40 : 52, lineHeight: 1 }}>$100,000</div>
        <p style={{ margin: '8px 0 22px', fontSize: 17, maxWidth: 420, lineHeight: 1.5 }}>of paper money to start, and 1,000 credits for competitions. Real prices, no real risk.</p>
        <div style={{ fontSize: 14, maxWidth: 420, borderBottom: `1px solid ${t.rule}` }}>
          {fact('Crypto and US stocks', 'prices every 30 s')}
          {fact('15-minute sprints and duels', playing ? `${playing} playing now` : 'a new sprint every quarter hour')}
          {fact('Your sign-ins, in your settings', 'sign out any device')}
        </div>
        <p style={{ fontSize: 14, marginTop: 18 }}><Link to="/" style={{ color: t.ink }}>Look around first</Link></p>
      </aside>
    </div>
  );
}
