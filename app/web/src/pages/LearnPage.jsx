import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS } from '@/v3/theme';
import { get, send } from '@/v3/api';
import useBackgroundChecks from '@/v3/useBackgroundChecks';
import { GUIDES, GLOSSARY } from '@/pages/learn/guides';

// Learn (v3 board "V3Learn"): /learn lists the guides with your progress, /learn/:slug reads one a
// section at a time.

const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };

export default function LearnPage() {
  useBackgroundChecks();
  const { slug } = useParams();
  return <V3Frame title="Learn">{({ t, narrow }) => (slug ? <Guide t={t} phone={narrow} slug={slug} /> : <List t={t} phone={narrow} />)}</V3Frame>;
}

function useProgress() {
  const [p, setP] = useState(null);
  const load = () => get('/api/me/learn').then(({ data }) => setP(Object.fromEntries((data || []).map((r) => [r.guide, r]))));
  useEffect(() => { load(); }, []);
  return [p, setP, load];
}
const doneShare = (g, row) => (row?.finished_at ? 1 : row ? Math.min(1, row.sections.filter((s) => g.sections.some((x) => x.id === s)).length / g.sections.length) : 0);

function Bar({ t, v }) {
  return (
    <div role="img" aria-label={`${Math.round(v * 100)}% done`} style={{ width: 120, height: 6, background: t.line, borderRadius: 3, overflow: 'hidden' }}>
      <div style={{ width: `${v * 100}%`, height: '100%', background: v >= 1 ? t.brand : t.ink }} />
    </div>
  );
}

function List({ t, phone }) {
  const [p] = useProgress();
  const [gloss, setGloss] = useState(false);
  const finished = p ? GUIDES.filter((g) => doneShare(g, p[g.slug]) >= 1).length : 0;
  const th = { textAlign: 'left', fontWeight: 500, fontSize: 12, color: t.mute, padding: '10px 14px 10px 0', borderBottom: `1px solid ${t.ink}` };
  const td = { padding: '14px 14px 14px 0', borderBottom: `1px solid ${t.rule}`, verticalAlign: 'middle' };
  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 56 }}>
      <section style={{ padding: phone ? '18px 0 16px' : '28px 0 20px', borderBottom: `2px solid ${t.ink}`, display: 'flex', alignItems: 'flex-end', gap: 32, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: phone ? 40 : 52, lineHeight: 1 }}>Learn</h1>
          <p style={{ margin: '8px 0 0', fontSize: 16, color: t.mute }}>Short guides you can practise right away with paper money.</p>
        </div>
        <div style={{ marginLeft: phone ? 0 : 'auto', fontSize: 15 }}><span style={{ fontFamily: MONO }}>{finished} of {GUIDES.length}</span> <span style={{ color: t.mute }}>guides finished</span></div>
      </section>
      <section style={{ paddingTop: 12 }}>
        {phone ? (
          GUIDES.map((g) => {
            const v = p ? doneShare(g, p[g.slug]) : 0;
            return (
              <Link key={g.slug} to={`/learn/${g.slug}`} style={{ display: 'block', padding: '14px 0', borderBottom: `1px solid ${t.rule}`, color: t.ink, textDecoration: 'none' }}>
                <div style={{ fontWeight: 600 }}>{g.title}</div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 6, fontSize: 13, color: t.mute }}>
                  <span>{g.level}</span><span>{g.minutes} min</span><Bar t={t} v={v} />
                </div>
              </Link>
            );
          })
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 15 }}>
            <thead><tr><th style={th}>Guide</th><th style={th}>Level</th><th style={th}>Time</th><th style={th}>Your progress</th><th style={th} /></tr></thead>
            <tbody>
              {GUIDES.map((g) => {
                const v = p ? doneShare(g, p[g.slug]) : 0;
                return (
                  <tr key={g.slug}>
                    <td style={td}><div style={{ fontWeight: 600 }}>{g.title}</div><div style={{ fontSize: 13, color: t.mute, marginTop: 2 }}>{g.blurb}</div></td>
                    <td style={{ ...td, color: t.mute }}>{g.level}</td>
                    <td style={{ ...td, fontFamily: MONO, color: t.mute }}>{g.minutes} min</td>
                    <td style={td}><Bar t={t} v={v} /></td>
                    <td style={{ ...td, textAlign: 'right' }}>
                      <Link to={`/learn/${g.slug}`} style={{ color: t.ink, fontWeight: 600 }}>{v >= 1 ? 'Review' : v > 0 ? 'Continue' : 'Start'}</Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div style={{ display: 'flex', gap: 24, marginTop: 18, fontSize: 14, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => setGloss(!gloss)} aria-expanded={gloss}
                  style={{ background: 'none', border: 0, padding: 0, font: 'inherit', color: t.ink, textDecoration: 'underline', cursor: 'pointer' }}>Glossary of trading terms</button>
          <Link to="/hub" state={{ room: 'newcomers' }} style={{ color: t.ink }}>Ask in # newcomers</Link>
          <Link to="/compete" style={{ color: t.ink }}>Practise in a sprint</Link>
        </div>
        {gloss && (
          <dl style={{ margin: '14px 0 0', maxWidth: 760, display: 'grid', gridTemplateColumns: phone ? '1fr' : '200px 1fr', columnGap: 18 }}>
            {GLOSSARY.map(([k, v]) => (
              <React.Fragment key={k}>
                <dt style={{ fontWeight: 600, padding: phone ? '10px 0 0' : '9px 0', borderTop: `1px solid ${t.rule}` }}>{k}</dt>
                <dd style={{ margin: 0, padding: phone ? '2px 0 10px' : '9px 0', borderTop: phone ? 0 : `1px solid ${t.rule}`, color: t.mute }}>{v}</dd>
              </React.Fragment>
            ))}
          </dl>
        )}
      </section>
    </div>
  );
}

function Guide({ t, phone, slug }) {
  const navigate = useNavigate();
  const g = GUIDES.find((x) => x.slug === slug);
  const [p, setP] = useProgress();
  const [i, setI] = useState(null);
  const row = p?.[slug];
  useEffect(() => {
    if (!g || p == null || i != null) return;
    // Resume at the first section you have not read.
    const first = g.sections.findIndex((s) => !row?.sections.includes(s.id));
    setI(first < 0 || row?.finished_at ? 0 : first);
  }, [g, p, i, row]);
  if (!g) return <p style={{ padding: '40px 0', fontFamily: SANS, color: t.mute }}>No such guide. <Link to="/learn" style={{ color: t.ink }}>All guides</Link></p>;
  if (i == null) return <p style={{ padding: '40px 0', fontFamily: SANS, color: t.mute }}>Loading</p>;
  const s = g.sections[i];
  const last = i === g.sections.length - 1;
  const read = async (finished) => {
    const { data } = await send('POST', `/api/me/learn/${slug}`, { section: s.id, finished });
    if (data) setP({ ...p, [slug]: data });
  };
  const next = async () => { await read(last); if (last) navigate('/learn'); else { setI(i + 1); window.scrollTo({ top: 0 }); } };
  const done = new Set(row?.sections || []);
  return (
    <div style={{ fontFamily: SANS, color: t.ink, padding: phone ? '16px 0 96px' : '28px 0 56px', display: 'flex', gap: 56, flexWrap: 'wrap' }}>
      <nav aria-label="Sections" style={{ flex: '0 0 240px', display: phone ? 'none' : 'block' }}>
        <Link to="/learn" style={{ fontSize: 13, color: t.mute }}>{'←'} All guides</Link>
        <ol style={{ listStyle: 'none', margin: '16px 0 0', padding: 0 }}>
          {g.sections.map((x, k) => (
            <li key={x.id}>
              <button type="button" onClick={() => setI(k)} aria-current={k === i ? 'step' : undefined}
                      style={{ display: 'flex', gap: 10, width: '100%', background: 'none', border: 0, borderLeft: `3px solid ${k === i ? t.brand : 'transparent'}`,
                               padding: '8px 10px', font: `14px ${SANS}`, color: k === i ? t.ink : t.mute, fontWeight: k === i ? 600 : 400, textAlign: 'left', cursor: 'pointer' }}>
                <span style={{ fontFamily: MONO, width: 16 }}>{done.has(x.id) ? '✓' : k + 1}</span>{x.title}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <article style={{ flex: '1 1 520px', maxWidth: 680, minWidth: 0 }}>
        {phone && <Link to="/learn" style={{ fontSize: 13, color: t.mute }}>{'←'} All guides</Link>}
        <div style={{ fontSize: 13, color: t.mute, marginTop: phone ? 10 : 0 }}>{g.title} {'·'} {g.level} {'·'} part {i + 1} of {g.sections.length}</div>
        <h1 style={{ margin: '6px 0 0', fontFamily: COND, fontWeight: 700, fontSize: phone ? 30 : 40, lineHeight: 1.1 }}>{s.title}</h1>
        {s.body.map((para, k) => <p key={k} style={{ fontSize: 17, lineHeight: 1.65, margin: '16px 0 0' }}>{para}</p>)}
        {s.try && (
          <p style={{ margin: '20px 0 0', padding: '12px 14px', borderLeft: `3px solid ${t.brand}`, background: t.surface, fontSize: 15 }}>
            Try it: <Link to={s.try.to} style={{ color: t.ink, fontWeight: 600 }}>{s.try.label}</Link>
          </p>
        )}
        <div style={{ display: 'flex', gap: 10, marginTop: 28 }}>
          {i > 0 && <button type="button" onClick={() => setI(i - 1)} style={{ background: 'transparent', color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4, padding: '10px 18px', font: `14px ${SANS}`, minHeight: 44, cursor: 'pointer' }}>Back</button>}
          <button type="button" onClick={next} style={{ background: t.btnBg, color: t.btnFg, border: 0, borderRadius: 4, padding: '10px 22px', font: `600 14px ${SANS}`, minHeight: 44, cursor: 'pointer' }}>
            {last ? 'Finish guide' : 'Next'}</button>
        </div>
      </article>
    </div>
  );
}
