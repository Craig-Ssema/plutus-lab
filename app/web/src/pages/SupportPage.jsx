import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS } from '@/v3/theme';
import { get, send } from '@/v3/api';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import useBackgroundChecks from '@/v3/useBackgroundChecks';

// Support (v3 board "V3Support").

const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };
const FAQ = [
  ['Is any of this real money?', 'No. Every account trades paper money at real prices. Prize credits stay inside the app and cannot be withdrawn, bought or transferred.'],
  ['Why did my order fill at a different price?', 'Orders fill at the serverâ€™s live price when they arrive, never at a price the browser sends. The review step shows an estimate; the fill shows the real price and the 0.1% fee.'],
  ['Why was my limit or stop order refused?', 'Limit and stop orders do not wait on a book yet. If the price is not at your level when you submit, the order is refused and the reason is shown, so nothing is left hanging.'],
  ['Why was my competition entry paused?', 'Entries that look like wash trading are paused and checked by a person. Your entry shows the reason; you can still see the standings meanwhile.'],
  ['How do I sign out on another device?', 'Settings, Sign-in and security, then Sign out next to that device, or Sign out everywhere else.'],
  ['Who can see my holdings?', 'Nobody, unless you turn on "Show holdings on my profile" in Settings, Privacy. Even then, only symbols and percentages are shown, never amounts.'],
  ['Why do stock prices stop moving at night?', 'US stocks trade 9:30 to 16:00 New York time on weekdays. Outside those hours the price is the last close. Crypto trades all the time.'],
];
const ERR = { bad_subject: 'Give the message a subject (3 to 140 characters).', bad_message: 'Write at least a sentence (10 characters).', ticket_limit: 'That is 5 messages today. We will get to them; try again tomorrow if it is urgent.' };
const ago = (s) => (s == null ? 'unknown' : s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`);
const when = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function SupportPage() {
  useBackgroundChecks();
  return <V3Frame title="Support">{({ t, narrow }) => <Support t={t} phone={narrow} />}</V3Frame>;
}

function Support({ t, phone }) {
  const { user } = useAuth();
  const location = useLocation();
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(0);
  const [form, setForm] = useState({ subject: '', message: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState(null);
  const loadMine = () => get('/api/me/support').then(({ data }) => setMine(data || []));
  useEffect(() => {
    get('/api/service-status').then(({ data }) => setStatus(data));
    loadMine();
    const x = setInterval(() => get('/api/service-status').then(({ data }) => setStatus(data)), 30000);
    return () => clearInterval(x);
  }, []);

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    const { error } = await send('POST', '/api/me/support', { ...form, page: location.state?.from || null });
    setBusy(false);
    if (error) { setMsg({ ok: false, text: ERR[error.error] || error.error || 'Could not send. Try again.' }); return; }
    setForm({ subject: '', message: '' });
    setMsg({ ok: true, text: 'Sent. The answer will appear under Your messages on this page.' });
    loadMine();
  };
  const field = { border: `1px solid ${t.line}`, borderRadius: 4, padding: 10, font: `15px ${SANS}`, background: t.surface, color: t.ink, width: '100%', boxSizing: 'border-box' };
  const lab = { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13, color: t.mute };
  const okColor = status ? (status.ok ? t.gain : t.loss) : t.mute;

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 56 }}>
      <section style={{ padding: phone ? '18px 0 16px' : '28px 0 20px', borderBottom: `2px solid ${t.ink}`, display: 'flex', alignItems: 'flex-end', gap: 32, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: phone ? 40 : 52, lineHeight: 1 }}>Support</h1>
        <span style={{ marginLeft: phone ? 0 : 'auto', fontSize: 14 }} role="status">
          <span aria-hidden="true" style={{ color: okColor }}>{'â—'}</span>{' '}
          {!status ? 'Checking the service' : status.ok ? 'All systems normal' : status.prices === 'stale' ? 'Prices are delayed' : 'Status unknown'}
          {status && <span style={{ color: t.mute }}>, prices updated {ago(status.prices_age_s)}</span>}
        </span>
      </section>
      <div style={{ display: 'flex', gap: 56, padding: '28px 0 0', flexWrap: 'wrap' }}>
        <section style={{ flex: '1 1 420px', minWidth: 0 }}>
          <h2 style={h2}>Common questions</h2>
          <div style={{ marginTop: 8 }}>
            {FAQ.map(([q, a], i) => (
              <div key={q} style={{ borderTop: `1px solid ${t.rule}` }}>
                <button type="button" onClick={() => setOpen(open === i ? -1 : i)} aria-expanded={open === i}
                        style={{ display: 'flex', width: '100%', background: 'none', border: 0, padding: '14px 0', font: `600 15px ${SANS}`, color: t.ink, textAlign: 'left', minHeight: 48, cursor: 'pointer' }}>
                  <span style={{ flex: 1 }}>{q}</span><span aria-hidden="true">{open === i ? 'âˆ’' : '+'}</span>
                </button>
                {open === i && <p style={{ margin: '0 0 14px', fontSize: 15, lineHeight: 1.55 }}>{a}</p>}
              </div>
            ))}
          </div>
          <p style={{ fontSize: 14, color: t.mute, marginTop: 14 }}>New to trading? The <Link to="/learn" style={{ color: t.ink }}>guides on Learn</Link> cover the basics in a few minutes each.</p>
        </section>
        <section style={{ flex: '1 1 420px', minWidth: 0 }}>
          <h2 style={h2}>Send us a message</h2>
          {!user ? (
            <p style={{ fontSize: 15, lineHeight: 1.5, marginTop: 12 }}>
              Messages are answered on this page, so they need an account. <Link to="/signin" state={{ from: '/support' }} style={{ color: t.ink, fontWeight: 600 }}>Sign in</Link> or{' '}
              <Link to="/signup" state={{ from: '/support' }} style={{ color: t.ink, fontWeight: 600 }}>create a free account</Link>.
            </p>
          ) : (
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
            <div style={{ fontSize: 13, color: t.mute }}>From <span style={{ color: t.ink }}>@{user?.username}</span>. We answer here, on this page.</div>
            <label style={lab}>Subject<input value={form.subject} maxLength={140} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="e.g. Order filled at a different price" style={field} /></label>
            <label style={lab}>Message<textarea rows={5} value={form.message} maxLength={4000} onChange={(e) => setForm({ ...form, message: e.target.value })} style={{ ...field, resize: 'vertical' }} /></label>
            <button type="submit" disabled={busy || form.subject.trim().length < 3 || form.message.trim().length < 10}
                    style={{ alignSelf: 'flex-start', background: t.btnBg, color: t.btnFg, border: 0, borderRadius: 4, padding: '12px 22px', font: `600 14px ${SANS}`, minHeight: 46, cursor: 'pointer',
                             opacity: busy || form.subject.trim().length < 3 || form.message.trim().length < 10 ? 0.5 : 1 }}>{busy ? 'Sending' : 'Send'}</button>
            {msg && <p role={msg.ok ? 'status' : 'alert'} style={{ margin: 0, fontSize: 14, color: msg.ok ? t.ink : t.loss }}>{msg.text}</p>}
          </form>
          )}
          {mine?.length > 0 && (
            <div style={{ marginTop: 28 }}>
              <h2 style={{ ...h2, fontSize: 18 }}>Your messages</h2>
              {mine.map((m) => (
                <div key={m.id} style={{ padding: '12px 0', borderTop: `1px solid ${t.rule}` }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
                    <span style={{ fontWeight: 600, flex: 1 }}>{m.subject}</span>
                    <span style={{ fontFamily: MONO, fontSize: 12, color: m.status === 'open' ? t.mute : t.ink }}>{m.status === 'open' ? 'Waiting' : m.status === 'answered' ? 'Answered' : 'Closed'}</span>
                  </div>
                  <div style={{ fontSize: 12, color: t.mute }}>{when(m.created_at)}</div>
                  {m.reply && <p style={{ margin: '8px 0 0', padding: '8px 12px', borderLeft: `3px solid ${t.brand}`, fontSize: 14, lineHeight: 1.5 }}>{m.reply}</p>}
                </div>
              ))}
            </div>
          )}
          {user?.is_admin && <p style={{ marginTop: 24, fontSize: 14, color: t.mute }}>Answer support messages in the <Link to="/admin/security" style={{ color: t.ink }}>security console</Link>.</p>}
        </section>
      </div>
    </div>
  );
}
