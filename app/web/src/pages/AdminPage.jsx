import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS } from '@/v3/theme';
import { get, send } from '@/v3/api';
import { useAuth } from '@/contexts/SupabaseAuthContext';

// Security console (v3 board "V3Admin") at /admin/security, admins only - every endpoint here
// checks is_admin on the server; the client check is courtesy.

const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };
const when = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const ago = (iso) => { const s = (Date.now() - new Date(iso)) / 1000; return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
const SEV = ['info', 'low', 'medium', 'high', 'critical'];

export default function AdminPage() {
  return <V3Frame title="Security console">{({ t, narrow }) => <Admin t={t} phone={narrow} />}</V3Frame>;
}

function Admin({ t, phone }) {
  const { user } = useAuth();
  const [audit, setAudit] = useState(null);
  const [sessions, setSessions] = useState(null);
  const [tickets, setTickets] = useState(null);
  const [denied, setDenied] = useState(false);
  const [minSev, setMinSev] = useState('info');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [draft, setDraft] = useState({});

  const load = async () => {
    const [a, s, k] = await Promise.all([get('/api/admin/audit'), get('/api/admin/sessions'), get('/api/admin/support')]);
    if (a.error?.status === 403 || a.error?.status === 401) { setDenied(true); return; }
    setAudit(a.data || []); setSessions(s.data || []); setTickets(k.data || []);
  };
  useEffect(() => { load(); const x = setInterval(load, 30000); return () => clearInterval(x); }, []);

  if (denied || (user && !user.is_admin)) return <p style={{ padding: '40px 0', fontFamily: SANS }}>This page is for admins.</p>;
  if (!audit) return <p style={{ padding: '40px 0', fontFamily: SANS, color: t.mute }}>Loading</p>;

  const active = sessions.filter((s) => !s.revoked_at);
  const day = audit.filter((e) => Date.now() - new Date(e.occurred_at) < 864e5);
  const serious = day.filter((e) => SEV.indexOf(e.severity) >= 3).length;
  const openTickets = tickets.filter((x) => x.status === 'open').length;
  const shown = audit.filter((e) => SEV.indexOf(e.severity) >= SEV.indexOf(minSev))
    .filter((e) => !q || `${e.kind} ${e.username || ''} ${e.actor_ip || ''} ${e.subject || ''}`.toLowerCase().includes(q.toLowerCase()));

  const revoke = async (id) => { await send('POST', `/api/admin/sessions/${id}/revoke`); load(); };
  const reply = async (id, close) => { await send('POST', `/api/admin/support/${id}/reply`, { reply: draft[id] || '', close }); setDraft({ ...draft, [id]: '' }); load(); };
  const sevColor = (s) => (s === 'critical' ? t.loss : s === 'high' ? t.ink : t.mute);
  const row = { display: 'flex', gap: 12, alignItems: 'baseline', padding: '10px 0', borderTop: `1px solid ${t.rule}`, fontSize: 14, flexWrap: 'wrap' };
  const btn = { background: 'transparent', color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4, padding: '5px 12px', font: `13px ${SANS}`, cursor: 'pointer', minHeight: 32 };

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 56 }}>
      <section style={{ display: 'flex', gap: 40, alignItems: 'flex-end', padding: phone ? '18px 0 14px' : '28px 0 20px', borderBottom: `2px solid ${t.ink}`, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 360px' }}>
          <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: phone ? 36 : 48, lineHeight: 1 }}>Security console</h1>
          <p style={{ margin: '8px 0 0', fontSize: 14, color: t.mute }}>
            The app's own view, admins only. Incidents, blocks and the responder are on <Link to="/admin/soc" style={{ color: t.ink, fontWeight: 600 }}>Security operations</Link>.
          </p>
        </div>
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto auto', columnGap: 28, rowGap: 6, fontSize: 14 }}>
          <dt style={{ color: t.mute }}>Signed-in sessions</dt><dd style={{ margin: 0, fontFamily: MONO, textAlign: 'right' }}>{active.length}</dd>
          <dt style={{ color: t.mute }}>Audit events, last 24 h</dt><dd style={{ margin: 0, fontFamily: MONO, textAlign: 'right' }}>{day.length}{serious ? `, ${serious} high` : ''}</dd>
          <dt style={{ color: t.mute }}>Support messages waiting</dt><dd style={{ margin: 0, fontFamily: MONO, textAlign: 'right', color: openTickets ? t.ink : t.mute }}>{openTickets}</dd>
        </dl>
      </section>

      <div style={{ display: 'flex', gap: 48, paddingTop: 26, flexWrap: 'wrap' }}>
        <section style={{ flex: '999 1 560px', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 14, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <h2 style={h2}>Audit events</h2>
            <label style={{ fontSize: 13, color: t.mute, display: 'flex', gap: 6, alignItems: 'center' }}>Minimum severity
              <select value={minSev} onChange={(e) => setMinSev(e.target.value)} style={{ border: `1px solid ${t.line}`, borderRadius: 4, padding: '4px 8px', background: t.surface, color: t.ink, font: `13px ${SANS}` }}>
                {SEV.map((s) => <option key={s} value={s}>{s === 'info' ? 'All' : s[0].toUpperCase() + s.slice(1)}</option>)}
              </select></label>
            <input aria-label="Filter events" value={q} onChange={(e) => setQ(e.target.value)} placeholder="kind, user, IP"
                   style={{ marginLeft: phone ? 0 : 'auto', border: `1px solid ${t.line}`, borderRadius: 4, padding: '6px 10px', font: `13px ${MONO}`, background: t.surface, color: t.ink, minWidth: 0 }} />
          </div>
          <div style={{ marginTop: 10, fontFamily: MONO, fontSize: 13 }}>
            {shown.length === 0 && <p style={{ color: t.mute, fontFamily: SANS }}>Nothing matches.</p>}
            {shown.slice(0, 120).map((e) => (
              <div key={e.id} style={{ borderTop: `1px solid ${t.rule}` }}>
                <button type="button" onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}
                        style={{ display: 'flex', gap: 12, width: '100%', background: 'none', border: 0, padding: '8px 0', font: `13px ${MONO}`, color: t.ink, textAlign: 'left', cursor: 'pointer', flexWrap: phone ? 'wrap' : 'nowrap' }}>
                  <span style={{ color: t.mute, whiteSpace: 'nowrap' }}>{when(e.occurred_at)}</span>
                  <span style={{ color: sevColor(e.severity), fontWeight: SEV.indexOf(e.severity) >= 3 ? 600 : 400, width: 64 }}>{e.severity}</span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {e.kind}{e.username ? ` ${e.username}` : ''}{e.actor_ip ? ` from ${e.actor_ip}` : ''}{e.subject ? `  ${e.subject}` : ''}</span>
                </button>
                {open === e.id && <pre style={{ margin: '0 0 10px', padding: 10, background: t.surface, border: `1px solid ${t.line}`, borderRadius: 4, fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(e.detail, null, 2)}</pre>}
              </div>
            ))}
          </div>
        </section>

        <div style={{ flex: '1 1 340px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 34 }}>
          <section>
            <h2 style={h2}>Signed-in sessions</h2>
            <div style={{ marginTop: 8 }}>
              {active.length === 0 && <p style={{ color: t.mute }}>Nobody is signed in.</p>}
              {active.slice(0, 40).map((s) => (
                <div key={s.id} style={row}>
                  <span style={{ fontWeight: 600, minWidth: 90 }}>{s.username}</span>
                  <span style={{ fontFamily: MONO, fontSize: 13, color: t.mute, flex: 1 }}>{s.ip || '—'}</span>
                  <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}>{ago(s.last_seen_at)}</span>
                  <button type="button" onClick={() => revoke(s.id)} style={btn}>Revoke</button>
                </div>
              ))}
            </div>
            <p style={{ fontSize: 12, color: t.mute }}>Revoke signs that device out now. Each revoke is written to the audit trail with your name.</p>
          </section>

          <section>
            <h2 style={h2}>Support inbox</h2>
            <div style={{ marginTop: 8 }}>
              {tickets.length === 0 && <p style={{ color: t.mute }}>No messages.</p>}
              {tickets.slice(0, 30).map((r) => (
                <div key={r.id} style={{ padding: '12px 0', borderTop: `1px solid ${t.rule}` }}>
                  <div style={{ display: 'flex', gap: 10 }}><span style={{ fontWeight: 600, flex: 1 }}>{r.subject}</span><span style={{ fontFamily: MONO, fontSize: 12, color: r.status === 'open' ? t.ink : t.mute }}>{r.status}</span></div>
                  <div style={{ fontSize: 12, color: t.mute }}>@{r.username || 'deleted'}, {ago(r.created_at)} ago{r.page ? `, from ${r.page}` : ''}</div>
                  <p style={{ margin: '6px 0 0', fontSize: 14, whiteSpace: 'pre-wrap' }}>{r.message}</p>
                  {r.reply && <p style={{ margin: '6px 0 0', fontSize: 14, color: t.mute }}>Answered: {r.reply}</p>}
                  {r.status !== 'closed' && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                      <input aria-label="Reply" value={draft[r.id] || ''} onChange={(e) => setDraft({ ...draft, [r.id]: e.target.value })} placeholder="Reply"
                             style={{ flex: 1, border: `1px solid ${t.line}`, borderRadius: 4, padding: 8, font: `14px ${SANS}`, background: t.surface, color: t.ink, minWidth: 0 }} />
                      <button type="button" onClick={() => reply(r.id, false)} disabled={!draft[r.id]} style={{ ...btn, background: t.btnBg, color: t.btnFg, border: 0, opacity: draft[r.id] ? 1 : 0.5 }}>Reply</button>
                      <button type="button" onClick={() => reply(r.id, true)} style={btn}>Close</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
