import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS } from '@/v3/theme';
import { get, send, uploadImage, IMAGE_ERR } from '@/v3/api';
import Avatar from '@/v3/Avatar';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { getDisplay, setDisplay } from '@/v3/display';
import { getNotifyPrefs, setNotifyPrefs } from '@/services/notificationService';
import useBackgroundChecks from '@/v3/useBackgroundChecks';

// Settings (v3 board "V3Settings").

const SECTIONS = [['profile', 'Profile'], ['security', 'Sign-in and security'], ['privacy', 'Privacy'],
                  ['notifications', 'Notifications'], ['display', 'Display and accessibility'], ['delete', 'Delete account']];
const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 24, letterSpacing: '0.01em', scrollMarginTop: 90 };
const h3 = { margin: '22px 0 6px', fontSize: 15, fontWeight: 600 };
const ERR = {
  wrong_password: 'That is not your current password.', weak_password: 'Use at least 12 characters.', bad_username: 'Handles are 3-32 letters, numbers, dots, dashes or underscores.',
  bio_too_long: 'Keep the bio to 300 characters.', confirm_required: 'Type DELETE to confirm.',
};
const errText = (e) => ERR[e?.error] || (e?.status === 409 || /duplicate|unique/i.test(e?.message || '') ? 'That handle is taken.' : e?.error || e?.message || 'Something went wrong.');
const when = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function device(ua) {
  const s = String(ua || '');
  const b = /Edg\//.test(s) ? 'Edge' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : /curl/i.test(s) ? 'curl' : 'A browser';
  const o = /Windows/.test(s) ? 'Windows' : /iPhone|iPad/.test(s) ? 'iPhone' : /Android/.test(s) ? 'Android' : /Mac OS/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '';
  return o ? `${b} on ${o}` : b;
}

export default function SettingsPage() {
  useBackgroundChecks();
  return <V3Frame title="Settings">{({ t, narrow }) => <Settings t={t} phone={narrow} />}</V3Frame>;
}

function Settings({ t, phone }) {
  const location = useLocation();
  useEffect(() => {
    const id = location.hash.slice(1);
    if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }), 300);
  }, [location.hash]);
  const field = { border: `1px solid ${t.line}`, borderRadius: 4, padding: 10, font: `15px ${SANS}`, background: t.surface, color: t.ink, width: '100%', boxSizing: 'border-box' };
  const solid = { background: t.btnBg, color: t.btnFg, border: 0, borderRadius: 4, padding: '10px 18px', font: `600 14px ${SANS}`, minHeight: 44, cursor: 'pointer' };
  const ghost = { background: 'transparent', color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4, padding: '8px 14px', font: `14px ${SANS}`, minHeight: 40, cursor: 'pointer' };
  const ctx = { t, phone, field, solid, ghost };
  return (
    <div style={{ display: 'flex', gap: 56, padding: phone ? '16px 0 110px' : '28px 0 64px', fontFamily: SANS, color: t.ink, flexWrap: 'wrap' }}>
      <nav aria-label="Settings sections" style={{ flex: '0 0 220px', position: phone ? 'static' : 'sticky', top: 90, alignSelf: 'flex-start', display: 'flex', flexDirection: phone ? 'row' : 'column', gap: phone ? 14 : 2, flexWrap: 'wrap' }}>
        <h1 style={{ margin: '0 0 10px', fontFamily: COND, fontWeight: 700, fontSize: 32, width: phone ? '100%' : 'auto' }}>Settings</h1>
        {SECTIONS.map(([k, label]) => (
          <a key={k} href={`#${k}`} onClick={(e) => { e.preventDefault(); document.getElementById(k)?.scrollIntoView({ behavior: 'smooth' }); }}
             style={{ color: k === 'delete' ? t.loss : t.mute, textDecoration: 'none', padding: phone ? 0 : '6px 0', fontSize: 14 }}>{label}</a>
        ))}
      </nav>
      <div style={{ flex: '1 1 560px', minWidth: 0, maxWidth: 720, display: 'flex', flexDirection: 'column', gap: 44 }}>
        <ProfileSection {...ctx} />
        <SecuritySection {...ctx} />
        <PrivacySection {...ctx} />
        <NotifySection {...ctx} />
        <DisplaySection {...ctx} />
        <DeleteSection {...ctx} />
      </div>
    </div>
  );
}

const Head = ({ t, id, title, sub }) => (
  <><h2 id={id} style={h2}>{title}</h2>{sub && <p style={{ margin: '4px 0 14px', color: t.mute, fontSize: 14 }}>{sub}</p>}</>
);
const Msg = ({ t, m }) => (m ? <p role={m.ok ? 'status' : 'alert'} style={{ margin: '10px 0 0', fontSize: 14, color: m.ok ? t.ink : t.loss }}>{m.text}</p> : null);

function Switch({ t, label, help, on, onChange, disabled }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 0', borderTop: `1px solid ${t.rule}` }}>
      <div style={{ flex: 1 }}><div>{label}</div>{help && <div style={{ fontSize: 13, color: t.mute }}>{help}</div>}</div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
              style={{ width: 46, height: 26, borderRadius: 13, border: 0, background: on ? t.ink : t.soft, position: 'relative', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1, flex: 'none' }}>
        <span style={{ position: 'absolute', top: 3, left: on ? 23 : 3, width: 20, height: 20, borderRadius: '50%', background: t.bg, transition: 'left 120ms' }} />
      </button>
    </div>
  );
}

function ProfileSection({ t, field, solid }) {
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [picMsg, setPicMsg] = useState(null);
  const [picBusy, setPicBusy] = useState(false);
  useEffect(() => { get('/api/me/settings').then(({ data }) => data && setF({ ...data, phone_number: data.phone_number || '', bio: data.bio || '', full_name: data.full_name || '' })); }, []);
  if (!f) return <section><Head t={t} id="profile" title="Profile" /><p style={{ color: t.mute }}>Loading</p></section>;
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    const { error } = await send('PATCH', '/api/me', { full_name: f.full_name.trim() || null, username: f.username.trim(), bio: f.bio.trim() || null, phone_number: f.phone_number.trim() || null });
    setBusy(false);
    setMsg(error ? { ok: false, text: errText(error) } : { ok: true, text: 'Saved.' });
  };
  const lab = { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13, color: t.mute };
  // Profile picture: the upload itself sets it on the server; the header
  // avatar hears about it through the 'plutus:avatar' event.
  const setPic = (url) => {
    setF((x) => ({ ...x, avatar_url: url }));
    try { window.dispatchEvent(new CustomEvent('plutus:avatar', { detail: url })); } catch { /* old browsers */ }
  };
  const pickPic = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPicBusy(true); setPicMsg(null);
    const { data, error } = await uploadImage(file, 'avatars');
    setPicBusy(false);
    if (error) { setPicMsg({ ok: false, text: IMAGE_ERR[error.message] || 'Could not upload that picture.' }); return; }
    setPic(data.publicUrl);
    setPicMsg({ ok: true, text: 'Profile picture updated.' });
  };
  const removePic = async () => {
    setPicBusy(true); setPicMsg(null);
    const { error } = await send('PATCH', '/api/me', { avatar_url: null });
    setPicBusy(false);
    if (error) { setPicMsg({ ok: false, text: 'Could not remove it. Try again.' }); return; }
    setPic(null);
    setPicMsg({ ok: true, text: 'Profile picture removed.' });
  };
  return (
    <section>
      <Head t={t} id="profile" title="Profile" sub="What other traders see on your public profile. Your email and phone are never shown." />
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16, flexWrap: 'wrap' }}>
        <Avatar t={t} name={f.full_name || f.username} url={f.avatar_url} size={64} you />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ ...solid, position: 'relative', display: 'inline-flex', alignItems: 'center', cursor: 'pointer', opacity: picBusy ? 0.6 : 1 }}>
              {picBusy ? 'Uploading' : f.avatar_url ? 'Change picture' : 'Add a picture'}
              <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={pickPic} disabled={picBusy}
                     style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' }} />
            </label>
            {f.avatar_url && <button type="button" onClick={removePic} disabled={picBusy}
                                     style={{ background: 'none', border: 0, color: t.ink, textDecoration: 'underline', font: 'inherit', fontSize: 14, cursor: 'pointer' }}>Remove</button>}
          </div>
          <span style={{ fontSize: 12, color: t.mute }}>PNG, JPG, GIF or WebP, up to 5 MB. Everyone can see it.</span>
          <Link to={`/u/${encodeURIComponent(f.username)}`} style={{ color: t.ink, fontSize: 14 }}>See your public profile</Link>
        </div>
      </div>
      <Msg t={t} m={picMsg} />
      <form onSubmit={save} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
        <label style={lab}>Display name<input value={f.full_name} maxLength={60} onChange={(e) => setF({ ...f, full_name: e.target.value })} style={field} /></label>
        <label style={lab}>Handle<input value={f.username} maxLength={32} onChange={(e) => setF({ ...f, username: e.target.value })} style={{ ...field, fontFamily: MONO }} /></label>
        <label style={lab}>Email<input value={f.email} readOnly style={{ ...field, color: t.mute }} aria-describedby="email-help" />
          <span id="email-help" style={{ fontSize: 12 }}>Used to sign in. Changing it is not available yet.</span></label>
        <label style={lab}>Phone (optional, private)<input value={f.phone_number} maxLength={30} inputMode="tel" onChange={(e) => setF({ ...f, phone_number: e.target.value })} style={field} /></label>
        <label style={{ ...lab, gridColumn: '1 / -1' }}>Bio<textarea rows={3} value={f.bio} maxLength={300} onChange={(e) => setF({ ...f, bio: e.target.value })} style={{ ...field, resize: 'vertical' }} />
          <span style={{ fontSize: 12, textAlign: 'right' }}>{f.bio.length}/300</span></label>
        <div><button type="submit" disabled={busy} style={{ ...solid, opacity: busy ? 0.6 : 1 }}>{busy ? 'Saving' : 'Save profile'}</button><Msg t={t} m={msg} /></div>
      </form>
    </section>
  );
}

function SecuritySection({ t, phone, field, solid, ghost }) {
  const [sessions, setSessions] = useState(null);
  const [logins, setLogins] = useState(null);
  const [pw, setPw] = useState({ current: '', next: '', again: '' });
  const [msg, setMsg] = useState(null);
  const [pmsg, setPmsg] = useState(null);
  const load = async () => {
    const [s, l] = await Promise.all([get('/api/me/sessions'), get('/api/me/logins')]);
    if (s.data) setSessions(s.data.filter((x) => !x.revoked_at && new Date(x.expires_at) > Date.now()));
    if (l.data) setLogins(l.data.slice(0, 8));
  };
  useEffect(() => { load(); }, []);
  const end = async (id) => { await send('DELETE', `/api/me/sessions/${id}`); load(); };
  const endOthers = async () => {
    const { data, error } = await send('POST', '/api/me/sessions/revoke-others');
    setMsg(error ? { ok: false, text: errText(error) } : { ok: true, text: `Signed out ${data.ended} other session${data.ended === 1 ? '' : 's'}.` }); load();
  };
  const change = async (e) => {
    e.preventDefault(); setPmsg(null);
    if (pw.next !== pw.again) { setPmsg({ ok: false, text: 'The new passwords do not match.' }); return; }
    const { data, error } = await send('POST', '/api/me/password', { current: pw.current, next: pw.next });
    if (error) { setPmsg({ ok: false, text: errText(error) }); return; }
    setPw({ current: '', next: '', again: '' });
    setPmsg({ ok: true, text: `Password changed. ${data.other_sessions_ended ? `${data.other_sessions_ended} other session${data.other_sessions_ended === 1 ? ' was' : 's were'} signed out.` : ''}` }); load();
  };
  const th = { textAlign: 'left', fontWeight: 500, fontSize: 12, color: t.mute, padding: '8px 10px 8px 0', borderBottom: `1px solid ${t.ink}` };
  const td = { padding: '10px 10px 10px 0', borderBottom: `1px solid ${t.rule}`, fontSize: 14, verticalAlign: 'top' };
  const lab = { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13, color: t.mute };
  return (
    <section>
      <Head t={t} id="security" title="Sign-in and security" sub="Where you are signed in, and how you sign in." />
      <h3 style={h3}>Signed in on</h3>
      {sessions == null ? <p style={{ color: t.mute }}>Loading</p> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th}>Device</th>{!phone && <th style={th}>Address</th>}<th style={th}>Last active</th><th style={th} /></tr></thead>
            <tbody>
              {sessions.map((x) => (
                <tr key={x.id}>
                  <td style={td}>{device(x.user_agent)} {x.current && <span style={{ fontSize: 12, color: t.mute }}>This device</span>}</td>
                  {!phone && <td style={{ ...td, fontFamily: MONO, fontSize: 13 }}>{x.ip || '—'}</td>}
                  <td style={td}>{when(x.last_seen_at)}</td>
                  <td style={{ ...td, textAlign: 'right' }}>{!x.current && <button type="button" onClick={() => end(x.id)} style={ghost}>Sign out</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ marginTop: 12 }}><button type="button" onClick={endOthers} style={ghost}>Sign out everywhere else</button><Msg t={t} m={msg} /></div>

      <h3 style={h3}>Recent sign-ins</h3>
      {logins?.map((l, i) => (
        <div key={i} style={{ display: 'flex', gap: 12, padding: '8px 0', borderTop: `1px solid ${t.rule}`, fontSize: 14, flexWrap: 'wrap' }}>
          <span style={{ width: 130 }}>{when(l.created_at)}</span>
          <span style={{ flex: 1, minWidth: 140 }}>{device(l.user_agent)} <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}>{l.ip}</span></span>
          <span style={{ color: l.succeeded ? t.mute : t.loss }}>{l.succeeded ? 'Signed in' : `Failed${l.failure ? `: ${l.failure.replace(/_/g, ' ')}` : ''}`}</span>
        </div>
      ))}
      {logins?.length === 0 && <p style={{ color: t.mute }}>No sign-ins recorded.</p>}

      <h3 style={h3}>Change password</h3>
      <form onSubmit={change} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <label style={lab}>Current password<input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} style={field} /></label>
        <label style={lab}>New password<input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} style={field} /></label>
        <label style={lab}>New password again<input type="password" autoComplete="new-password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} style={field} /></label>
        <div style={{ gridColumn: '1 / -1' }}>
          <button type="submit" disabled={!pw.current || pw.next.length < 12} style={{ ...solid, opacity: !pw.current || pw.next.length < 12 ? 0.5 : 1 }}>Change password</button>
          <span style={{ marginLeft: 12, fontSize: 13, color: t.mute }}>At least 12 characters. Other devices are signed out.</span>
          <Msg t={t} m={pmsg} />
        </div>
      </form>
    </section>
  );
}

function PrivacySection({ t }) {
  const [p, setP] = useState(null);
  const [msg, setMsg] = useState(null);
  useEffect(() => { get('/api/me/settings').then(({ data }) => data && setP({ show_holdings: data.show_holdings, dm_open: data.dm_open })); }, []);
  const flip = async (k, v) => {
    setP({ ...p, [k]: v });
    const { error } = await send('PATCH', '/api/me', { [k]: v });
    if (error) { setP((x) => ({ ...x, [k]: !v })); setMsg({ ok: false, text: errText(error) }); } else setMsg(null);
  };
  return (
    <section>
      <Head t={t} id="privacy" title="Privacy" sub="Choose what others can see and who can reach you." />
      {p ? (
        <>
          <Switch t={t} label="Show holdings on my profile" help="Which assets you hold, their share of your portfolio and return in percent. Never quantities or money." on={p.show_holdings} onChange={(v) => flip('show_holdings', v)} />
          <Switch t={t} label="Messages from people I do not follow" help="When off, only people you follow (or have written to) can message you." on={p.dm_open} onChange={(v) => flip('dm_open', v)} />
        </>
      ) : <p style={{ color: t.mute }}>Loading</p>}
      <Msg t={t} m={msg} />
    </section>
  );
}

function NotifySection({ t }) {
  const [p, setP] = useState(getNotifyPrefs);
  const flip = (k, v) => { const next = { ...p, [k]: v }; setP(next); setNotifyPrefs(next); };
  return (
    <section>
      <Head t={t} id="notifications" title="Notifications" sub="What the bell shows you. These apply on this device." />
      <Switch t={t} label="Trade fills" help="Each buy and sell, including stop loss and take profit." on={p.fills} onChange={(v) => flip('fills', v)} />
      <Switch t={t} label="Big moves" help="Large gains or losses across your portfolio." on={p.moves} onChange={(v) => flip('moves', v)} />
      <Switch t={t} label="Price alerts" help="Alerts you set on Trade." on={p.alerts} onChange={(v) => flip('alerts', v)} />
      <Switch t={t} label="New sign-ins" help="Always on: you should hear about a sign-in you did not make." on disabled onChange={() => {}} />
    </section>
  );
}

function DisplaySection({ t }) {
  const [d, setD] = useState(getDisplay);
  const flip = (k, v) => { const next = { ...d, [k]: v }; setD(next); setDisplay(next); };
  return (
    <section>
      <Head t={t} id="display" title="Display and accessibility" sub="These apply on this device." />
      <Switch t={t} label="Larger text" help="Everything on the page about an eighth bigger." on={d.large} onChange={(v) => flip('large', v)} />
      <Switch t={t} label="Higher contrast" on={d.contrast} onChange={(v) => flip('contrast', v)} />
      <Switch t={t} label="Reduce motion" help="No animations or sliding transitions." on={d.motion} onChange={(v) => flip('motion', v)} />
      <p style={{ margin: '10px 0 0', fontSize: 13, color: t.mute }}>Light or Terminal colours: use the switch at the top of every page.</p>
    </section>
  );
}

function DeleteSection({ t, field }) {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [word, setWord] = useState('');
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const armed = word === 'DELETE' && pw.length > 0;
  const del = async () => {
    setBusy(true); setMsg(null);
    const { error } = await send('POST', '/api/me/delete', { password: pw, confirm: word });
    setBusy(false);
    if (error) { setMsg({ ok: false, text: errText(error) }); return; }
    try { await signOut(); } catch { /* the session is already gone */ }
    navigate('/', { replace: true });
  };
  return (
    <section style={{ border: `1px solid ${t.loss}`, borderRadius: 6, padding: 18 }}>
      <Head t={t} id="delete" title="Delete account" sub="Removes your profile, posts, follows, group memberships and messages, and signs you out everywhere. Your past trades stay in the order ledger without your name. This cannot be undone." />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13, color: t.mute }}>Type DELETE to confirm
          <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="DELETE" autoComplete="off" style={{ ...field, fontFamily: MONO }} /></label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13, color: t.mute }}>Your password
          <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} style={field} /></label>
      </div>
      <button type="button" disabled={!armed || busy} onClick={del}
              style={{ marginTop: 14, background: armed ? t.loss : 'transparent', color: armed ? '#FFFFFF' : t.loss, border: `1px solid ${t.loss}`, borderRadius: 4,
                       padding: '10px 18px', font: `600 14px ${SANS}`, minHeight: 44, cursor: armed ? 'pointer' : 'default' }}>{busy ? 'Deleting' : 'Delete my account'}</button>
      <Msg t={t} m={msg} />
    </section>
  );
}
