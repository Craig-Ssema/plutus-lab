import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { get, send } from '@/v3/api';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import useBackgroundChecks from '@/v3/useBackgroundChecks';

// Trader profile (v3 board "V3Profile"): /u/:username, and /profile for your own.

const UP = '▲', DOWN = '▼', DASH = '—', EN = '–';
const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const pct = (v, d = 2) => (v == null ? DASH : `${v > 0 ? UP : v < 0 ? DOWN : ''} ${Math.abs(Number(v)).toFixed(d)}%`);
const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const initials = (p) => String(p.full_name || p.username || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const big = { fontFamily: COND, fontWeight: 700, fontSize: 34, lineHeight: 1.1 };
const qtyFmt = (q) => Number(q).toLocaleString('en-US', { maximumFractionDigits: Number(q) >= 100 ? 2 : 6 });
const when = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

export default function ProfilePage() {
  useBackgroundChecks();
  return <V3Frame title="Profile">{({ t, narrow }) => <Profile t={t} phone={narrow} />}</V3Frame>;
}

function Profile({ t, phone }) {
  const { username } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const name = username || user?.username;
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [tab, setTab] = useState('posts');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!name) return;
    let alive = true;
    setD(null); setErr(null);
    get(`/api/profile/${encodeURIComponent(name)}`).then(({ data, error }) => {
      if (!alive) return;
      if (data) setD(data); else setErr(error?.status === 404 ? 'not_found' : error?.message || 'could not load');
    });
    return () => { alive = false; };
  }, [name]);

  if (err) return <p style={{ padding: '40px 0', fontFamily: SANS, color: err === 'not_found' ? t.mute : t.loss }}>
    {err === 'not_found' ? `There is no trader called ${name}.` : `Could not load this profile: ${err}`} <Link to="/hub?tab=people" style={{ color: t.ink }}>Find people</Link></p>;
  if (!d) return <p style={{ padding: '40px 0', fontFamily: SANS, color: t.mute }}>Loading</p>;

  const p = d.profile;
  const s = d.stats;
  const follow = async () => {
    setBusy(true);
    const on = !p.following;
    const { error } = await send(on ? 'POST' : 'DELETE', `/api/users/${p.id}/follow`);
    setBusy(false);
    if (!error) setD({ ...d, profile: { ...p, following: on, followers: p.followers + (on ? 1 : -1) }, can_message: d.can_message || on });
  };
  const btn = { border: `1px solid ${t.line}`, borderRadius: 4, padding: '10px 18px', font: `14px ${SANS}`, minHeight: 44, cursor: 'pointer', background: 'transparent', color: t.ink, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' };
  const tabs = [['posts', 'Posts'], ['trades', 'Verified trades'], ['comps', 'Competitions']];
  if (d.holdings) tabs.push(['holdings', 'Holdings']);
  const fills = d.posts.filter((x) => x.fill);

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 56 }}>
      <section style={{ display: 'flex', gap: phone ? 16 : 28, alignItems: 'flex-end', padding: phone ? '20px 0 18px' : '32px 0 24px', flexWrap: 'wrap', borderBottom: `2px solid ${t.ink}` }}>
        <span aria-hidden="true" style={{ width: phone ? 64 : 96, height: phone ? 64 : 96, borderRadius: '50%', background: p.is_me ? t.brand : t.ink, color: p.is_me ? '#111317' : t.btnFg,
                                          display: 'grid', placeItems: 'center', font: `600 ${phone ? 22 : 32}px ${SANS}`, flex: 'none' }}>{p.avatar_url
                                            ? <img src={p.avatar_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%', display: 'block' }} />
                                            : initials(p)}</span>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: phone ? 32 : 44, lineHeight: 1 }}>{p.full_name || p.username}</h1>
          <div style={{ marginTop: 6, color: t.mute, display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 14 }}>
            <span>@{p.username}</span>
            <span>Joined {new Date(p.created_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}</span>
            <span><span style={{ color: t.ink }}>{p.followers}</span> follower{p.followers === 1 ? '' : 's'}</span>
            <span><span style={{ color: t.ink }}>{p.following_count}</span> following</span>
            {p.follows_you && <span>Follows you</span>}
          </div>
          {p.bio ? <p style={{ margin: '10px 0 0', fontSize: 15, maxWidth: 560, lineHeight: 1.5 }}>{p.bio}</p>
            : p.is_me && <p style={{ margin: '10px 0 0', fontSize: 14, color: t.mute }}>No bio yet. Add one in Settings.</p>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {p.is_me ? (
            <Link to="/settings#profile" style={{ ...btn, background: t.btnBg, color: t.btnFg, borderColor: t.btnBg, fontWeight: 600 }}>Edit profile</Link>
          ) : (
            <>
              <button type="button" onClick={follow} disabled={busy}
                      style={{ ...btn, background: p.following ? 'transparent' : t.btnBg, color: p.following ? t.ink : t.btnFg, borderColor: t.ink, fontWeight: 600 }}>
                {p.following ? 'Following' : 'Follow'}</button>
              {d.can_message
                ? <Link to="/hub" state={{ dm: { id: p.id, username: p.username } }} style={btn}>Message</Link>
                : <span style={{ ...btn, color: t.mute, cursor: 'default' }} title="They only take messages from people they follow">Messages closed</span>}
              <Link to="/compete" state={{ duelWith: p.username }} style={btn}>Challenge to a duel</Link>
            </>
          )}
        </div>
      </section>

      <section style={{ display: 'flex', gap: phone ? 24 : 48, padding: '22px 0', flexWrap: 'wrap', borderBottom: `1px solid ${t.line}`, alignItems: 'flex-end' }}>
        {/* the monthly season was switched off 2026-10-24: sprints and duels only */}
        <div><div style={{ fontSize: 13, color: t.mute }}>Sprint wins</div><div style={big}>{s.sprint_wins || 0}</div></div>
        <div><div style={{ fontSize: 13, color: t.mute }}>Duels won{EN}lost</div><div style={big}>{s.duels.wins}{EN}{s.duels.losses}</div></div>
        <div><div style={{ fontSize: 13, color: t.mute }}>Calls right</div>
          <div style={big}>{s.calls.judged ? <>{Math.round((s.calls.right / s.calls.judged) * 100)}% <span style={{ fontSize: 18, fontWeight: 500, color: t.mute }}>of {s.calls.judged}</span></> : DASH}</div></div>
      </section>

      <div role="tablist" aria-label="Profile" style={{ display: 'flex', gap: 24, fontSize: 15, marginTop: 18, borderBottom: `1px solid ${t.line}`, overflowX: 'auto' }}>
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  style={{ background: 'none', border: 0, borderBottom: `3px solid ${tab === k ? t.brand : 'transparent'}`, padding: '8px 0', font: 'inherit',
                           fontWeight: tab === k ? 600 : 400, color: tab === k ? t.ink : t.mute, minHeight: 40, cursor: 'pointer', whiteSpace: 'nowrap' }}>{label}</button>
        ))}
      </div>

      <section style={{ maxWidth: 760 }}>
        {tab === 'posts' && (d.posts.length ? d.posts.map((x) => (
          <Item key={x.id} t={t} title={x.sentiment ? `${x.sentiment === 'bull' ? `${UP} Bull` : `${DOWN} Bear`} call, ${x.symbol}` : 'Post'}
                meta={`${when(x.created_at)}${x.replies ? `, ${x.replies} repl${x.replies === 1 ? 'y' : 'ies'}` : ''}, ${x.agree} agree, ${x.disagree} disagree`}
                right={x.move_pct != null ? `${pct(x.move_pct, 1)} since${x.right == null ? '' : x.right ? ', right' : ', wrong'}` : ''}
                color={x.move_pct != null ? tone(Number(x.move_pct), t) : t.mute} body={x.content} />
        )) : <Empty t={t}>No posts yet.</Empty>)}
        {tab === 'trades' && (fills.length ? fills.map((x) => {
          const f = x.fill; const since = f.now && f.price ? ((f.now - f.price) / f.price) * 100 * (f.side === 'sell' ? -1 : 1) : null;
          return <Item key={x.id} t={t} title={`${f.side === 'sell' ? 'Sold' : 'Bought'} ${qtyFmt(f.amount)} ${f.symbol}`} meta={new Date(f.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                       right={since == null ? '' : `${pct(since, 1)}${f.side === 'sell' ? ' avoided' : ''}`} color={tone(since, t)}
                       body={`At ${money(f.price, f.price < 1 ? 4 : 2)}. Attached to a post, read from the order history by the server.`} />;
        }) : <Empty t={t}>No verified trades. A trade shows here when it is attached to a post.</Empty>)}
        {tab === 'comps' && (d.comps.length ? d.comps.map((c) => (
          <Item key={c.id} t={t} title={c.name} meta={c.status === 'RUNNING' ? 'Running' : c.status === 'OPEN' ? 'Starts soon' : `Finished ${when(c.ends_at)}`}
                right={c.return_pct == null ? '' : pct(c.return_pct, 1)} color={tone(Number(c.return_pct), t)}
                body={c.rank ? `${c.status === 'CLOSED' ? ordinal(c.rank) : `#${c.rank}`} of ${c.entrants}` : 'Not ranked yet'}
                link={`/compete?c=${c.id}`} />
        )) : <Empty t={t}>Has not entered a public competition yet.</Empty>)}
        {tab === 'holdings' && d.holdings && (
          <>
            {p.is_me && !d.holdings_public && <p style={{ fontSize: 13, color: t.mute, margin: '14px 0 0' }}>Only you can see this. Turn on "Show holdings on my profile" in Settings to share it.</p>}
            {d.holdings.length ? d.holdings.map((h) => (
              <Item key={h.symbol} t={t} title={h.symbol} meta={h.weight_pct != null ? `${h.weight_pct.toFixed(1)}% of the portfolio` : ''}
                    right={h.return_pct == null ? '' : `${pct(h.return_pct, 1)} on cost`} color={tone(h.return_pct, t)} link={`/trade?symbol=${h.symbol}`} />
            )) : <Empty t={t}>Holds nothing right now.</Empty>}
          </>
        )}
        <p style={{ margin: '14px 0 0', fontSize: 13, color: t.mute }}>Public profiles show returns in percent, never account size. Holdings stay hidden unless the trader turns them on.</p>
      </section>
    </div>
  );
}

function Item({ t, title, meta, right, color, body, link }) {
  return (
    <article style={{ padding: '16px 0', borderBottom: `1px solid ${t.rule}` }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
        {link ? <Link to={link} style={{ fontWeight: 600, color: t.ink, textDecoration: 'none' }}>{title}</Link> : <span style={{ fontWeight: 600 }}>{title}</span>}
        <span style={{ fontSize: 12, color: t.mute }}>{meta}</span>
        {right && <span style={{ marginLeft: 'auto', fontFamily: MONO, color }}>{right}</span>}
      </div>
      {body && <div style={{ marginTop: 4, fontSize: 15, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{body}</div>}
    </article>
  );
}
const Empty = ({ t, children }) => <p style={{ color: t.mute, padding: '18px 0', margin: 0 }}>{children}</p>;
