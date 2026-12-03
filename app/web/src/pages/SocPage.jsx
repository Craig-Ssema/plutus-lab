import React, { useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { responderCommand } from '@/services/securityService';
import { useSocStream } from './soc/useSocStream';
import {
  SANS, COND, MONO, RULES, hhmmss, secs, ago, rate, sevStyle, seenBy, Spark, Gauge,
} from './soc/socKit';
import V3Frame from '@/v3/V3Frame';

// SOC page: live incidents, blocks waiting for approval, traffic and latency panels.

/** What the gauge shows: the newest incident and how far its containment got. */
function containment(d, now) {
  if (!d) return { state: 'idle' };
  const recent = d.responder?.recent || [];
  const fresh = (d.incidents || []).filter((i) => !String(i.title).endsWith('[before restart]'));
  const inc = fresh.find((i) => now - i.first < 600);
  const lastDone = recent.find((r) => r.segments?.mttc != null);
  if (!inc) return { state: 'idle', last: lastDone };
  const recs = recent.filter((r) => r.incident === inc.id);
  const done = recs.find((r) => r.segments?.mttc != null);
  const t0 = inc.t_first_event || inc.first;
  if (done) return { state: 'contained', inc, rec: done, secs: done.segments.mttc, segs: done.segments };
  const rec = recs[0];
  if (rec && String(rec.outcome).startsWith('WAITING')) return { state: 'waiting', inc, rec, secs: now - t0, running: true };
  if (rec) return { state: 'not', inc, rec };
  if (now - inc.first < 60) return { state: 'running', inc, secs: now - t0, running: true };
  return { state: 'idle', last: lastDone };
}

export default function SocPage() {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/" replace />;
  return <V3Frame title="Security operations">{({ t }) => <Soc t={t} />}</V3Frame>;
}

function Soc({ t }) {
  const { user, loading } = useAuth();
  const admin = !!user?.is_admin;
  const { data, live, error, offset } = useSocStream(admin);
  const [clock, setClock] = useState(Date.now());
  const [sel, setSel] = useState(null);
  const [ask, setAsk] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  useEffect(() => { const id = setInterval(() => setClock(Date.now()), 200); return () => clearInterval(id); }, []);

  const now = clock / 1000 + offset;               // server time
  const c = useMemo(() => containment(data, now), [data, now]);
  const incidents = (data?.incidents || []).slice(0, 25);
  const cur = incidents.find((i) => i.id === sel) || incidents[0];
  const recent = data?.responder?.recent || [];
  const pending = data?.responder?.pending || [];
  const blocks = data?.responder?.blocks || [];
  const curRec = cur && recent.find((r) => r.incident === cur.id && r.segments?.mttc != null)
    || (cur && recent.find((r) => r.incident === cur.id));
  const curPending = cur && pending.find((p) => p.incident === cur.id);
  const mttcs = recent.map((r) => r.segments?.mttc).filter((x) => x != null).sort((a, b) => a - b);
  const median = mttcs.length ? mttcs[Math.floor(mttcs.length / 2)] : null;
  const lastHour = (data?.incidents || []).filter((i) => now - i.first < 3600 && !String(i.title).endsWith('[before restart]'));

  const send = async () => {
    setBusy(true);
    const { data: r, error: e } = await responderCommand({ op: ask.op, incident: ask.incident, ip: ask.ip, reason });
    setBusy(false);
    setNote(e ? `Not sent: ${e.error || `HTTP ${e.status}`}` : (r.outcome || r.status));
    setAsk(null); setReason('');
  };

  if (loading) return <div style={{ minHeight: '100vh', background: t.bg }} />;
  if (!user) return <Navigate to="/" replace />;

  // inside V3Frame: it provides the background, fonts, width and side gutters
  const page = { color: t.ink, fontFamily: SANS, fontSize: 14 };
  const wrap = {};
  const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };
  const th = { fontWeight: 500, fontSize: 12, color: t.mute, padding: '10px 12px 10px 0', borderBottom: `1px solid ${t.ink}`, textAlign: 'left' };
  const td = { padding: '10px 12px 10px 0', borderBottom: `1px solid ${t.rule}`, verticalAlign: 'top' };
  const ghost = { background: 'transparent', color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4, padding: '6px 12px', font: `13px ${SANS}`, minHeight: 34, cursor: 'pointer' };
  const solid = { background: t.btnBg, color: t.btnFg, border: 0, borderRadius: 4, padding: '8px 14px', font: `600 13px ${SANS}`, minHeight: 36, cursor: 'pointer' };
  const label = { fontSize: 12, color: t.mute };
  const card = { background: t.surface, border: `1px solid ${t.line}`, borderRadius: 6, padding: 18 };

  if (!admin) {
    return (
      <div style={page}><div style={{ ...wrap, padding: '64px 16px' }}>
        <h1 style={h2}>Security operations</h1>
        <p style={{ color: t.mute }}>This page is for administrators.</p>
        <Link to="/settings#security" style={{ color: t.ink }}>Your own account security</Link>
      </div></div>
    );
  }

  const gaugeWord = {
    idle: 'Nothing open', running: 'Detected - deciding', waiting: 'Waiting for approval',
    contained: 'Contained', not: 'Not enforced',
  }[c.state];
  // A dry-run decision is the responder working as configured (log, don't act) - not a failure.
  const dry = c.state === 'not' && /dry-run/i.test(`${c.rec?.mode || ''} ${c.rec?.outcome || ''}`);
  const gaugeText = dry ? 'Dry run - logged, not enforced' : gaugeWord;
  const gaugeSecs = c.state === 'idle' ? null : c.secs;
  const ifaces = data?.net?.ifaces || [];
  const netEvents = data?.net?.events || [];
  const lat = data?.latency;
  const latStale = lat?.t && now - lat.t > 3 * (lat.every_s || 30);
  const modes = data?.responder?.modes || {};

  return (
    <div style={page}>
      {/* header */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', padding: '24px 0 4px' }}>
          <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: 'clamp(30px, 5vw, 40px)', lineHeight: 1 }}>Security operations</h1>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: live && data ? t.ink : (error ? t.loss : t.mute) }}
                aria-live="polite">
            <span style={{ width: 8, height: 8, borderRadius: 4, background: live && data ? t.gain : (error ? t.loss : t.soft) }} />
            {live && data ? 'Live' : (error ? `Reconnecting - ${error}` : 'Connecting')}
          </span>
          <span style={{ marginLeft: 'auto', fontFamily: MONO, fontSize: 13, color: t.mute }}>{hhmmss(now)}</span>
          <Link to="/admin/security" style={{ ...ghost, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>Console</Link>
        </div>
      </div>

      <div style={{ ...wrap, paddingTop: 24, paddingBottom: 48 }}>
        {!data && (
          <p role="status" style={{ color: t.mute, margin: '0 0 20px' }}>
            {error ? `Feed unavailable: ${error}. Retrying.` : 'Loading the live feed from mon-01…'}
          </p>
        )}
        {data && <>
        {/* sensors strip */}
        <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginBottom: 20, fontSize: 13 }}>
          {(data?.sensors || []).map((s) => (
            <span key={s.name} style={{ color: s.ok ? t.ink : t.loss }}>
              {s.ok ? '●' : '○'} {s.name} <span style={{ color: t.mute }}>{ago(s.last, now)}</span>
            </span>
          ))}
          <span style={{ color: t.mute }}>
            Responder: {Object.entries(modes).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'}
          </span>
        </div>

        {/* top row: gauge + headline numbers */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16, marginBottom: 28 }}>
          <section style={{ ...card, display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }} aria-label="Time to contain">
            <Gauge seconds={gaugeSecs} running={!!c.running} t={t} />
            <div style={{ minWidth: 140 }}>
              <div style={label}>Time to contain</div>
              <div style={{ fontFamily: MONO, fontSize: 34, fontWeight: 600, lineHeight: 1.1 }}>
                {gaugeSecs == null ? '—' : secs(gaugeSecs, c.running ? 1 : 2)}
              </div>
              <div style={{ marginTop: 4, color: c.state === 'not' && !dry ? t.loss : (dry ? t.mute : t.ink), fontWeight: 600 }}>{gaugeText}</div>
              {c.inc && <div style={{ ...label, marginTop: 4 }}>{c.inc.rule} · {c.inc.title}</div>}
              {c.state === 'idle' && c.last && (
                <div style={{ ...label, marginTop: 4 }}>Last: {secs(c.last.segments.mttc)} ({c.last.rule}, {ago(c.last.t_saw, now)})</div>
              )}
              {c.segs && (
                <div style={{ ...label, marginTop: 6, fontFamily: MONO }}>
                  {[['transport', 'transport'], ['detection', 'detect'], ['pickup', 'pickup'], ['approval', 'approve'], ['action', 'block']]
                    .filter(([k]) => c.segs[k] != null).map(([k, w]) => `${w} ${secs(c.segs[k])}`).join(' · ')}
                </div>
              )}
            </div>
          </section>
          <section style={card} aria-label="Summary">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <div><div style={label}>Incidents, last hour</div><div style={{ fontFamily: MONO, fontSize: 28, fontWeight: 600 }}>{lastHour.length}</div></div>
              <div><div style={label}>Median time to contain</div><div style={{ fontFamily: MONO, fontSize: 28, fontWeight: 600 }}>{secs(median)}</div></div>
              <div><div style={label}>Contained now</div><div style={{ fontFamily: MONO, fontSize: 28, fontWeight: 600 }}>{blocks.length}</div></div>
              <div><div style={label}>Waiting for approval</div>
                <div style={{ fontFamily: MONO, fontSize: 28, fontWeight: 600, color: pending.length ? t.brand : t.ink }}>{pending.length}</div></div>
            </div>
          </section>
        </div>
        {note && (
          <div role="status" style={{ ...card, marginBottom: 20, display: 'flex', gap: 12, alignItems: 'center' }}>
            <span style={{ flex: 1 }}>{note}</span>
            <button type="button" style={ghost} onClick={() => setNote(null)}>Dismiss</button>
          </div>
        )}

        {/* incidents + selected */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', gap: 24, marginBottom: 32 }}>
          <section aria-label="Incidents" style={{ minWidth: 0 }}>
            <h2 style={h2}>Incidents</h2>
            <div style={{ overflow: 'auto', maxHeight: 560 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10, fontSize: 13 }}>
                <thead><tr>
                  <th style={th}>Time</th><th style={th}>Rule</th><th style={th}>What</th><th style={th}>Source</th><th style={th}>Seen by</th>
                </tr></thead>
                <tbody>
                  {incidents.length === 0 && (
                    <tr><td style={{ ...td, color: t.mute }} colSpan={5}>No incidents yet.</td></tr>
                  )}
                  {incidents.map((i) => {
                    const on = cur && i.id === cur.id;
                    const old = String(i.title).endsWith('[before restart]');
                    return (
                      <tr key={i.id} onClick={() => setSel(i.id)} tabIndex={0}
                          onKeyDown={(e) => { if (e.key === 'Enter') setSel(i.id); }}
                          aria-selected={on}
                          style={{ cursor: 'pointer', background: on ? t.pick : 'transparent', opacity: old ? 0.55 : 1 }}>
                        <td style={{ ...td, fontFamily: MONO, whiteSpace: 'nowrap' }}>{hhmmss(i.first)}</td>
                        <td style={{ ...td, ...sevStyle(i.severity, t), whiteSpace: 'nowrap' }}>{i.rule}</td>
                        <td style={td}>{String(i.title).replace('  [before restart]', '')}</td>
                        <td style={{ ...td, fontFamily: MONO, whiteSpace: 'nowrap', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}
                            title={Array.isArray(i.key) ? i.key.join(' ↔ ') : (i.key || '')}>
                          {Array.isArray(i.key) ? i.key.join(' ↔ ') : (i.key || '—')}
                        </td>
                        <td style={{ ...td, whiteSpace: 'nowrap', color: t.mute }}>{seenBy(i)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <aside aria-label="Selected incident" style={{ ...card, alignSelf: 'start' }}>
            {!cur && <p style={{ margin: 0, color: t.mute }}>Pick an incident to see what the responder did.</p>}
            {cur && (
              <>
                <div style={{ ...label, fontFamily: MONO }}>{cur.id}</div>
                <h2 style={{ ...h2, marginTop: 6 }}>{String(cur.title).replace('  [before restart]', '')}</h2>
                <div style={{ marginTop: 6, fontSize: 13 }}>
                  <span style={sevStyle(cur.severity, t)}>{cur.severity}</span>
                  <span style={{ color: t.mute }}> · {cur.rule} - {RULES[cur.rule] || cur.rule_name} · {cur.count} event{cur.count === 1 ? '' : 's'} · seen by {seenBy(cur)}</span>
                </div>
                <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 16px', margin: '16px 0', fontSize: 13 }}>
                  <dt style={label}>First event</dt><dd style={{ margin: 0, fontFamily: MONO }}>{hhmmss(cur.t_first_event || cur.first)}</dd>
                  <dt style={label}>Last event</dt><dd style={{ margin: 0, fontFamily: MONO }}>{hhmmss(cur.last)}</dd>
                  <dt style={label}>Decision</dt>
                  <dd style={{ margin: 0 }}>
                    {curRec ? `${curRec.action || '—'} ${curRec.target ? `→ ${curRec.target}` : ''} (${curRec.mode})` : 'none recorded'}
                  </dd>
                  <dt style={label}>Outcome</dt>
                  <dd style={{ margin: 0, color: curRec && /FAIL|ERROR|NOT/.test(String(curRec.outcome)) ? t.loss : t.ink }}>
                    {curRec?.outcome || '—'}{curRec?.enforce_at ? ` at ${curRec.enforce_at}` : ''}
                  </dd>
                  <dt style={label}>Time to contain</dt>
                  <dd style={{ margin: 0, fontFamily: MONO }}>{secs(curRec?.segments?.mttc)}</dd>
                  {curRec?.decided_by && (<><dt style={label}>Decided by</dt><dd style={{ margin: 0 }}>{curRec.decided_by}{curRec.reason ? ` - ${curRec.reason}` : ''}</dd></>)}
                </dl>
                {(cur.evidence || []).length > 0 && (
                  <>
                    <div style={label}>Evidence</div>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontFamily: MONO, fontSize: 12, lineHeight: 1.6 }}>
                      {cur.evidence.slice(-6).map((e, k) => <li key={k} style={{ overflowWrap: 'anywhere' }}>{e}</li>)}
                    </ul>
                  </>
                )}
                {curPending && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
                    <button type="button" style={solid} onClick={() => setAsk({ op: 'approve', incident: cur.id, what: `${curPending.action} ${curPending.target}` })}>Approve</button>
                    <button type="button" style={ghost} onClick={() => setAsk({ op: 'reject', incident: cur.id, what: `${curPending.action} ${curPending.target}` })}>Reject</button>
                  </div>
                )}
              </>
            )}
          </aside>
        </div>

        {/* contained now */}
        <section aria-label="Contained now" style={{ marginBottom: 32 }}>
          <h2 style={h2}>Contained now</h2>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10, fontSize: 13 }}>
              <thead><tr>
                <th style={th}>Address</th><th style={th}>Where</th><th style={th}>Rule</th><th style={th}>Since</th>
                <th style={th}>Expires</th><th style={th}>Verified</th><th style={th} />
              </tr></thead>
              <tbody>
                {blocks.length === 0 && <tr><td style={{ ...td, color: t.mute }} colSpan={7}>Nothing blocked.</td></tr>}
                {blocks.map((b) => (
                  <tr key={`${b.at}-${b.ip}`}>
                    <td style={{ ...td, fontFamily: MONO }}>{b.ip}</td>
                    <td style={td}>{b.at === 'FW1' ? 'FW1 (edge)' : b.at === 'APP' ? 'Sign-in (app)' : 'R1 (inside)'}</td>
                    <td style={td}>{b.foreign ? 'not ours' : (b.rule || '—')}</td>
                    <td style={{ ...td, fontFamily: MONO }}>{hhmmss(b.since)}</td>
                    <td style={{ ...td, fontFamily: MONO }}>{b.expires ? `in ${Math.max(0, Math.round((b.expires - now) / 60))} min` : '—'}</td>
                    <td style={{ ...td, color: b.on_r1 ? t.ink : t.loss }}>{b.on_r1 ? 'on the device' : 'missing - reconciling'}</td>
                    <td style={td}>
                      {!b.foreign && (
                        <button type="button" style={ghost} onClick={() => setAsk({ op: 'unblock', ip: b.ip, what: `unblock ${b.ip} at ${b.at}` })}>Unblock</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data?.responder?.r1_ok === false && (
            <p style={{ color: t.loss, fontSize: 13 }}>R1 API not answering: {data.responder.r1_error || 'unknown error'}</p>
          )}
        </section>

        {/* traffic + latency */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', gap: 24 }}>
          <section aria-label="Traffic per tier">
            <h2 style={h2}>Traffic per tier</h2>
            <p style={{ ...label, margin: '4px 0 10px' }}>
              R1 interface counters, every 5 s{data?.net?.t ? ` · read ${ago(data.net.t, now)}` : ''}
              {data?.net?.error && <span style={{ color: t.loss }}> · {data.net.error}</span>}
            </p>
            {ifaces.map((f) => {
              const hist = f.hist || [];
              return (
                <div key={f.name} style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', alignItems: 'center',
                                           padding: '8px 0', borderBottom: `1px solid ${t.rule}` }}>
                  <div style={{ flex: '1 1 110px' }}>
                    <div style={{ fontWeight: 600 }}>{f.label}</div>
                    <div style={{ ...label, fontFamily: MONO }}>
                      {f.name} · <span style={{ color: f.up === false ? t.loss : t.mute }}>{f.up === false ? `DOWN (${f.state})` : (f.state === '?' || !f.state ? 'state unknown' : 'up')}</span>
                    </div>
                  </div>
                  <Spark values={hist.map((h) => h[1] + h[2])} color={f.up === false ? t.loss : t.ink} label={`${f.label} traffic`} />
                  <div style={{ fontFamily: MONO, fontSize: 13, textAlign: 'right', minWidth: 96 }}>
                    <div>↓ {rate(f.rx_bps)}</div><div>↑ {rate(f.tx_bps)}</div>
                  </div>
                </div>
              );
            })}
            {ifaces.length === 0 && <p style={{ color: t.mute }}>No counters yet.</p>}

            <h3 style={{ margin: '20px 0 4px', fontFamily: COND, fontWeight: 600, fontSize: 16 }}>Network events</h3>
            <p style={{ ...label, margin: '0 0 6px' }}>
              Link state changes on R1, as seen by each {data?.net?.every_s || 5} s poll (times are ±{data?.net?.every_s || 5} s)
            </p>
            {netEvents.length === 0 && <p style={{ color: t.mute, fontSize: 13, margin: '6px 0' }}>No link changes since mon-01 started.</p>}
            {netEvents.length > 0 && (
              <ol style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: 13 }} aria-label="Link state changes, newest first">
                {netEvents.slice(0, 10).map((ev) => (
                  <li key={`${ev.t}-${ev.iface}`} style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', padding: '6px 0',
                                                         borderBottom: `1px solid ${t.rule}` }}>
                    <span style={{ fontFamily: MONO }}>{hhmmss(ev.t)}</span>
                    <span style={{ fontWeight: 600, minWidth: 48 }}>{ev.label}</span>
                    <span style={{ color: ev.up ? t.ink : t.loss, fontWeight: 600 }}>{ev.up ? 'up' : `DOWN (${ev.state})`}</span>
                    <span style={{ color: t.mute }}>
                      {ev.iface}{ev.down_for != null ? ` · was down ${secs(ev.down_for, 0)}` : ''} · {ago(ev.t, now)}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-label="Market data latency">
            <h2 style={h2}>Market data latency</h2>
            <p style={{ ...label, margin: '4px 0 10px' }}>
              Round trip from {lat?.from || 'the lab'}{lat?.t ? ` · ${ago(lat.t, now)}` : ''}
              {latStale && <span style={{ color: t.loss }}> · stale</span>}
            </p>
            {(lat?.targets || []).map((x) => (
              <div key={x.name} style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', alignItems: 'center',
                                         padding: '8px 0', borderBottom: `1px solid ${t.rule}` }}>
                <div style={{ flex: '1 1 110px' }}>
                  <div style={{ fontWeight: 600 }}>{x.name}</div>
                  <div style={label}>median {x.median_ms == null ? '—' : `${Math.round(x.median_ms)} ms`}</div>
                </div>
                <Spark values={(x.hist || []).map((h) => (Array.isArray(h) ? h[1] : h))} color={t.ink} label={`${x.name} latency`} />
                <div style={{ fontFamily: MONO, fontSize: 16, textAlign: 'right', minWidth: 80, color: x.ms == null ? t.loss : t.ink }}>
                  {x.ms == null ? `fail${x.status ? ` ${x.status}` : ''}` : `${Math.round(x.ms)} ms`}
                </div>
              </div>
            ))}
            {!lat && <p style={{ color: t.mute }}>The probe has not reported yet.</p>}
          </section>
        </div>
        </>}
      </div>

      {/* reason dialog: every console action is audited and needs a reason */}
      {ask && (
        <div role="dialog" aria-modal="true" aria-label="Confirm action"
             style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'grid', placeItems: 'center', padding: 16, zIndex: 200 }}>
          <div style={{ ...card, width: 'min(440px, 100%)' }}>
            <h2 style={h2}>{ask.op[0].toUpperCase() + ask.op.slice(1)}</h2>
            <p style={{ color: t.mute, fontSize: 13 }}>{ask.what}. This is recorded in the audit log with your name.</p>
            <label style={label} htmlFor="soc-reason">Reason (5-300 characters)</label>
            <textarea id="soc-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={300}
                      style={{ width: '100%', marginTop: 6, background: t.bg, color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4,
                               padding: 8, font: `14px ${SANS}`, boxSizing: 'border-box' }} />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
              <button type="button" style={ghost} onClick={() => { setAsk(null); setReason(''); }}>Cancel</button>
              <button type="button" style={{ ...solid, opacity: busy || reason.trim().length < 5 ? 0.5 : 1 }}
                      disabled={busy || reason.trim().length < 5} onClick={send}>{busy ? 'Sending' : 'Send'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
