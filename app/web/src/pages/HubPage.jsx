import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { get, send, uploadImage, IMAGE_ERR } from '@/v3/api';
import Avatar from '@/v3/Avatar';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import useBackgroundChecks from '@/v3/useBackgroundChecks';

// Hub (v3 board "V3Hub"): the floor (posts), channels and groups, people, and a chat drawer for
// rooms, groups and direct messages.

const UP = '▲', DOWN = '▼', DASH = '—';
const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };
const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const solid = (t) => ({ background: t.btnBg, color: t.btnFg, border: `1px solid ${t.btnBg}`, borderRadius: 4, padding: '7px 14px',
                        font: `600 14px ${SANS}`, minHeight: 38, cursor: 'pointer' });
const ghost = (t) => ({ background: 'transparent', color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4, padding: '7px 12px',
                        font: `13px ${SANS}`, minHeight: 36, cursor: 'pointer' });
const quiet = (t) => ({ background: 'none', border: 0, padding: '6px 0', font: `13px ${SANS}`, color: t.mute, cursor: 'pointer', minHeight: 32 });
const field = (t) => ({ border: `1px solid ${t.line}`, borderRadius: 4, padding: 10, font: `15px ${SANS}`, background: t.surface, color: t.ink,
                        width: '100%', boxSizing: 'border-box', minWidth: 0 });
const initials = (name) => String(name || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
const pxFmt = (p) => (p == null ? DASH : money(Number(p), Number(p) < 1 ? 4 : 2));
const qtyFmt = (q) => Number(q).toLocaleString('en-US', { maximumFractionDigits: Number(q) >= 100 ? 2 : 6 });

function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const ERR = {
  empty_post: 'Write something first.', too_long: 'Posts are 500 characters at most.',
  post_limit: 'That is 20 posts this hour. Take a breather and try later.',
  no_such_order: 'That trade is not in your order history.', sentiment_needs_symbol: 'Pick the asset you are bullish or bearish on.',
  unknown_symbol: 'That asset is not on Plutus.', own_post: 'You cannot vote on your own post.',
  invite_required: 'That group is private: you need an invite.', not_a_member: 'Join the group to post in it.',
};
const errText = (e) => ERR[e?.error] || e?.error || e?.message || 'Something went wrong.';

const TABS = [['floor', 'Floor'], ['news', 'News'], ['channels', 'Channels and groups'], ['people', 'People']];

export default function HubPage() {
  useBackgroundChecks();
  return <V3Frame title="Hub">{({ t, narrow }) => <Hub t={t} phone={narrow} />}</V3Frame>;
}

function Hub({ t, phone }) {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const tab = new URLSearchParams(location.search).get('tab') || 'floor';
  const [chat, setChat] = useState({ open: false, thread: null });   // thread: { kind: 'room'|'group'|'dm', id, name, meta }
  const [unread, setUnread] = useState(0);
  const openThread = useCallback((thread) => setChat({ open: true, thread }), []);
  const openDm = useCallback((u) => openThread({ kind: 'dm', id: u.id, name: u.username, meta: 'Direct message' }), [openThread]);
  // A profile's Message button lands here with the person in router state.
  useEffect(() => {
    const dm = location.state?.dm;
    if (dm?.id) { openDm(dm); navigate(location.pathname + location.search, { replace: true, state: null }); }
    const room = location.state?.room;   // e.g. Learn's "Ask in # newcomers"
    if (room) { openThread({ kind: 'room', id: room, name: `# ${room}`, meta: 'Channel' }); navigate(location.pathname + location.search, { replace: true, state: null }); }
  }, [location.state]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    const load = () => get('/api/dm').then(({ data }) => { if (alive && data) setUnread(data.reduce((s, x) => s + (x.unread || 0), 0)); });
    load(); const x = setInterval(load, 30000);
    return () => { alive = false; clearInterval(x); };
  }, []);

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 110 : 56 }}>
      <nav aria-label="Hub" style={{ display: 'flex', gap: 22, padding: '14px 0 0', borderBottom: `1px solid ${t.line}`, fontSize: 14, overflowX: 'auto' }}>
        {TABS.map(([k, label]) => (
          <button key={k} type="button" aria-current={tab === k ? 'page' : undefined} onClick={() => navigate(k === 'floor' ? '/hub' : `/hub?tab=${k}`)}
                  style={{ background: 'none', border: 0, borderBottom: `3px solid ${tab === k ? t.brand : 'transparent'}`, padding: '6px 0 10px',
                           font: 'inherit', fontWeight: tab === k ? 600 : 400, color: tab === k ? t.ink : t.mute, cursor: 'pointer', whiteSpace: 'nowrap' }}>{label}</button>
        ))}
      </nav>
      {tab === 'floor' && <Floor t={t} phone={phone} me={user} onDm={openDm} onRoom={openThread} />}
      {tab === 'news' && <News t={t} phone={phone} />}
      {tab === 'channels' && <Channels t={t} phone={phone} onOpen={openThread} />}
      {tab === 'people' && <People t={t} phone={phone} onDm={openDm} />}
      <ChatDrawer t={t} phone={phone} me={user} state={chat} setState={setChat} unread={unread} setUnread={setUnread}
                  onBrowse={() => { setChat((s) => ({ ...s, open: false })); navigate('/hub?tab=channels'); }}
                  onPeople={() => { setChat((s) => ({ ...s, open: false })); navigate('/hub?tab=people'); }} />
    </div>
  );
}

// ---- the floor -------------------------------------------------------------------------

function Floor({ t, phone, me, onDm, onRoom }) {
  const [tab, setTab] = useState('everyone');
  const [posts, setPosts] = useState(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState(null);

  const load = useCallback(async () => {
    const { data, error } = await get(`/api/hub/feed?tab=${tab}`);
    if (data) { setPosts(data); setMore(data.length === 30); setErr(null); } else setErr(errText(error));
  }, [tab]);
  useEffect(() => { setPosts(null); load(); const x = setInterval(load, 60000); return () => clearInterval(x); }, [load]);

  const older = async () => {
    const last = posts?.at(-1);
    if (!last) return;
    const { data } = await get(`/api/hub/feed?tab=${tab}&before=${encodeURIComponent(last.created_at)}`);
    if (data) { setPosts((p) => [...p, ...data.filter((x) => !p.some((y) => y.id === x.id))]); setMore(data.length === 30); }
  };
  const patch = (id, change) => setPosts((p) => p.map((x) => (x.id === id ? { ...x, ...change } : x)));
  const follow = async (post) => {
    const on = !post.following;
    setPosts((p) => p.map((x) => (x.author_id === post.author_id ? { ...x, following: on } : x)));
    const { error } = await send(on ? 'POST' : 'DELETE', `/api/users/${post.author_id}/follow`);
    if (error) setPosts((p) => p.map((x) => (x.author_id === post.author_id ? { ...x, following: !on } : x)));
  };

  return (
    <div style={{ display: 'flex', gap: 56, paddingTop: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
      <main style={{ flex: '999 1 560px', minWidth: 0, maxWidth: 700 }}>
        <Composer t={t} onPosted={() => { if (tab !== 'everyone') setTab('everyone'); else load(); }} />
        <div role="tablist" aria-label="Feed" style={{ display: 'flex', gap: 18, margin: '22px 0 4px', borderBottom: `1px solid ${t.line}`, fontSize: 14 }}>
          {[['following', 'Following'], ['everyone', 'Everyone'], ['top', 'Top this month']].map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                    style={{ background: 'none', border: 0, borderBottom: `2px solid ${tab === k ? t.ink : 'transparent'}`, padding: '6px 0 9px', font: 'inherit',
                             fontWeight: tab === k ? 600 : 400, color: tab === k ? t.ink : t.mute, cursor: 'pointer', minHeight: 36 }}>{label}</button>
          ))}
        </div>
        {err && <p style={{ color: t.loss }}>Could not load the floor: {err}</p>}
        {!posts && !err && <p style={{ color: t.mute }}>Loading</p>}
        {posts?.length === 0 && (
          <p style={{ color: t.mute, padding: '20px 0' }}>
            {tab === 'following' ? 'Nothing from people you follow yet. Follow traders from Everyone or People.' : 'Nothing here yet. Be the first to post.'}
          </p>
        )}
        {posts?.map((p) => (
          <Post key={p.id} t={t} phone={phone} p={p} me={me} onPatch={(c) => patch(p.id, c)} onFollow={() => follow(p)}
                onDm={() => onDm({ id: p.author_id, username: p.username })}
                onDelete={() => setPosts((x) => x.filter((y) => y.id !== p.id))} />
        ))}
        {more && <button type="button" onClick={older} style={{ ...ghost(t), marginTop: 14 }}>Older posts</button>}
      </main>
      <Rail t={t} onRoom={onRoom} />
    </div>
  );
}

// ---- pictures and GIFs -------------------------------------------------------------
// A picture is uploaded first (POST /api/storage/media) and the post or DM
// then carries its url. The server only accepts the sender's own uploads.

const IMG_TYPES = 'image/png,image/jpeg,image/gif,image/webp';

function useAttach() {
  const [url, setUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setErr(null);
    const { data, error } = await uploadImage(file, 'media');
    setBusy(false);
    if (error) { setErr(IMAGE_ERR[error.message] || 'Could not add that picture.'); return; }
    setUrl(data.publicUrl);
  };
  return { url, busy, err, pick, clear: () => { setUrl(null); setErr(null); } };
}

function AttachButton({ t, a, style }) {
  return (
    <label style={{ ...ghost(t), position: 'relative', display: 'inline-flex', alignItems: 'center', opacity: a.busy ? 0.6 : 1, ...style }}>
      {a.busy ? 'Adding' : a.url ? 'Change picture' : 'Picture or GIF'}
      <input type="file" accept={IMG_TYPES} onChange={a.pick} disabled={a.busy} aria-label="Add a picture or GIF"
             style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' }} />
    </label>
  );
}

/** A posted picture: fits the column, opens full size in a new tab. */
function Picture({ t, url, maxH = 360, style }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', maxWidth: '100%', ...style }}>
      <img src={url} alt="Attached picture" loading="lazy"
           style={{ display: 'block', maxWidth: '100%', maxHeight: maxH, borderRadius: 6, border: `1px solid ${t.line}` }} />
    </a>
  );
}

function Composer({ t, onPosted }) {
  const a = useAttach();
  const [text, setText] = useState('');
  const [lean, setLean] = useState(null);          // 'bull' | 'bear' | null
  const [symbol, setSymbol] = useState('');
  const [fill, setFill] = useState(null);          // one of my orders
  const [pick, setPick] = useState(null);          // 'trade' | 'lean' | null
  const [orders, setOrders] = useState(null);
  const [symbols, setSymbols] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    if (pick === 'trade' && orders == null) get('/api/me/orders?limit=12').then(({ data }) => setOrders(data || []));
    if (pick === 'lean' && !symbols.length) get('/api/markets').then(({ data }) => setSymbols((data?.assets || data || []).map((a) => a.symbol).filter(Boolean)));
  }, [pick, orders, symbols.length]);

  const post = async () => {
    setBusy(true); setMsg(null);
    const body = { content: text };
    if (fill) body.order_id = fill.id;
    if (lean) { body.sentiment = lean; body.symbol = symbol || fill?.symbol; }
    if (a.url) body.image_url = a.url;
    const { error } = await send('POST', '/api/hub/posts', body);
    setBusy(false);
    if (error) { setMsg(errText(error)); return; }
    setText(''); setLean(null); setSymbol(''); setFill(null); setPick(null); a.clear();
    onPosted();
  };
  const ready = !!text.trim() || !!a.url;

  const chip = (on) => ({ ...ghost(t), borderColor: on ? t.ink : t.line, background: on ? t.chip : 'transparent', fontWeight: on ? 600 : 400 });
  return (
    <section aria-label="New post" style={{ background: t.surface, border: `1px solid ${t.line}`, borderRadius: 6, padding: 12 }}>
      <label style={{ display: 'block', fontSize: 12, color: t.mute }}>Post
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value.slice(0, 500))} placeholder="What are you seeing?"
                  style={{ ...field(t), marginTop: 6, resize: 'vertical', font: `15px/1.4 ${SANS}` }} />
      </label>
      {a.url && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 8 }}>
          <Picture t={t} url={a.url} maxH={180} />
          <button type="button" onClick={a.clear} style={quiet(t)}>Remove</button>
        </div>
      )}
      {a.err && <p role="alert" style={{ margin: '8px 0 0', fontSize: 13, color: t.loss }}>{a.err}</p>}
      {(fill || lean) && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 8, fontSize: 13 }}>
          {lean && <span style={{ fontFamily: MONO }}>{lean === 'bull' ? `${UP} Bull` : `${DOWN} Bear`}, {symbol || fill?.symbol || '?'}</span>}
          {fill && <span style={{ fontFamily: MONO, color: t.mute }}>Fill: {fill.type === 'sell' ? 'sold' : 'bought'} {qtyFmt(fill.amount)} {fill.symbol} at {pxFmt(fill.price)}</span>}
        </div>
      )}
      {pick === 'trade' && (
        <div style={{ marginTop: 10, borderTop: `1px solid ${t.rule}` }}>
          {orders == null && <p style={{ color: t.mute, fontSize: 13 }}>Loading your trades</p>}
          {orders?.length === 0 && <p style={{ color: t.mute, fontSize: 13 }}>No trades yet. Make one on Trade, then attach it here.</p>}
          {orders?.map((o) => (
            <button key={o.id} type="button" onClick={() => { setFill(o); setPick(null); }}
                    style={{ display: 'flex', width: '100%', gap: 10, padding: '8px 4px', border: 0, borderBottom: `1px solid ${t.rule}`, background: fill?.id === o.id ? t.chip : 'transparent',
                             color: t.ink, font: `13px ${MONO}`, textAlign: 'left', cursor: 'pointer', minHeight: 36 }}>
              <span style={{ width: 40 }}>{o.type === 'sell' ? 'Sell' : 'Buy'}</span>
              <span style={{ flex: 1 }}>{qtyFmt(o.amount)} {o.symbol} at {pxFmt(o.price)}</span>
              <span style={{ color: t.mute }}>{ago(o.created_at)}</span>
            </button>
          ))}
        </div>
      )}
      {pick === 'lean' && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" aria-pressed={lean === 'bull'} onClick={() => setLean(lean === 'bull' ? null : 'bull')} style={chip(lean === 'bull')}>{UP} Bull</button>
          <button type="button" aria-pressed={lean === 'bear'} onClick={() => setLean(lean === 'bear' ? null : 'bear')} style={chip(lean === 'bear')}>{DOWN} Bear</button>
          <select aria-label="Asset" value={symbol || fill?.symbol || ''} onChange={(e) => setSymbol(e.target.value)}
                  style={{ ...field(t), width: 'auto', padding: '7px 10px', font: `14px ${MONO}` }}>
            <option value="">Asset</option>
            {symbols.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => setPick(pick === 'trade' ? null : 'trade')} aria-expanded={pick === 'trade'} style={chip(!!fill)}>
          {fill ? 'Trade attached' : 'Attach a trade'}</button>
        <button type="button" onClick={() => setPick(pick === 'lean' ? null : 'lean')} aria-expanded={pick === 'lean'} style={chip(!!lean)}>Bull or bear</button>
        <AttachButton t={t} a={a} style={a.url ? { borderColor: t.ink, background: t.chip, fontWeight: 600 } : null} />
        {(fill || lean) && <button type="button" onClick={() => { setFill(null); setLean(null); setSymbol(''); }} style={quiet(t)}>Clear</button>}
        <span style={{ marginLeft: 'auto', fontFamily: MONO, fontSize: 12, color: text.length > 450 ? t.loss : t.mute }}>{text.length}/500</span>
        <button type="button" onClick={post} disabled={busy || a.busy || !ready} style={{ ...solid(t), opacity: busy || a.busy || !ready ? 0.5 : 1 }}>{busy ? 'Posting' : 'Post'}</button>
      </div>
      {msg && <p role="alert" style={{ margin: '8px 0 0', fontSize: 13, color: t.loss }}>{msg}</p>}
    </section>
  );
}

function Post({ t, phone, p, me, onPatch, onFollow, onDm, onDelete, reply }) {
  const [open, setOpen] = useState(false);
  const [replies, setReplies] = useState(null);
  const [draft, setDraft] = useState('');
  const [msg, setMsg] = useState(null);
  const f = p.fill;
  const since = f && f.now && f.price ? ((Number(f.now) - Number(f.price)) / Number(f.price)) * 100 * (f.side === 'sell' ? -1 : 1) : null;

  const vote = async (v) => {
    const next = p.my_vote === v ? 0 : v;
    const { data, error } = await send('POST', `/api/hub/posts/${p.id}/vote`, { vote: next });
    if (error) { setMsg(errText(error)); return; }
    onPatch(data);
  };
  const loadReplies = async () => { const { data } = await get(`/api/hub/posts/${p.id}/replies`); setReplies(data || []); };
  const toggle = () => { if (!open && replies == null) loadReplies(); setOpen(!open); };
  const sendReply = async () => {
    const { error } = await send('POST', '/api/hub/posts', { content: draft, parent_id: p.id });
    if (error) { setMsg(errText(error)); return; }
    setDraft(''); setMsg(null); loadReplies(); onPatch({ replies: (p.replies || 0) + 1 });
  };
  const del = async () => { const { error } = await send('DELETE', `/api/hub/posts/${p.id}`); if (!error) onDelete(); };

  const btn = (label, on, onClick, aria) => (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={aria}
            style={{ ...quiet(t), color: on ? t.ink : t.mute, fontWeight: on ? 600 : 400 }}>{label}</button>
  );
  return (
    <article style={{ padding: reply ? '10px 0 6px' : '16px 0 8px', borderBottom: reply ? 0 : `1px solid ${t.rule}`, borderTop: reply ? `1px solid ${t.rule}` : 0 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: phone ? 'wrap' : 'nowrap' }}>
        <Avatar t={t} name={p.username} url={p.avatar_url} size={reply ? 28 : 36} you={p.mine} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <Link to={`/u/${encodeURIComponent(p.username)}`} style={{ fontWeight: 600, color: t.ink, textDecoration: 'none' }}>{p.mine ? 'You' : p.username}</Link>
          <div style={{ fontSize: 12, color: t.mute }}>{p.tag ? `${p.tag} · ` : ''}{ago(p.created_at)}</div>
        </div>
        {p.sentiment && <span style={{ fontFamily: MONO, fontSize: 13, whiteSpace: 'nowrap', paddingTop: 2 }}>{p.sentiment === 'bull' ? `${UP} Bull` : `${DOWN} Bear`}, {p.symbol}</span>}
        {!p.mine && !reply && (
          <span style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={onFollow} style={p.following ? ghost(t) : { ...solid(t), minHeight: 36, padding: '6px 12px', fontSize: 13 }}>{p.following ? 'Following' : 'Follow'}</button>
            <button type="button" onClick={onDm} style={ghost(t)}>Message</button>
          </span>
        )}
      </div>
      {p.content && <p style={{ margin: `8px 0 0 ${phone ? 0 : (reply ? 38 : 46)}px`, fontSize: 15, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{p.content}</p>}
      {p.image_url && <div style={{ margin: `10px 0 0 ${phone ? 0 : (reply ? 38 : 46)}px` }}><Picture t={t} url={p.image_url} maxH={reply ? 220 : 420} /></div>}
      {f && (
        <div style={{ margin: `10px 0 0 ${phone ? 0 : 46}px`, display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'baseline', fontSize: 13,
                      border: `1px solid ${t.line}`, borderRadius: 4, padding: '8px 10px' }}>
          <span style={{ fontWeight: 600 }} title="Read from this trader's order history by the server">Verified fill</span>
          <span style={{ fontFamily: MONO }}>{f.side === 'sell' ? 'Sold' : 'Bought'} {qtyFmt(f.amount)} {f.symbol} at {pxFmt(f.price)}</span>
          <span style={{ fontFamily: MONO, color: t.mute }}>{ago(f.at)} ago</span>
          {since != null && <span style={{ fontFamily: MONO, color: tone(since, t) }}>{since > 0 ? UP : since < 0 ? DOWN : ''} {Math.abs(since).toFixed(2)}% since</span>}
        </div>
      )}
      <div style={{ display: 'flex', gap: 18, margin: `6px 0 0 ${phone ? 0 : (reply ? 38 : 46)}px`, flexWrap: 'wrap' }}>
        {!p.mine && btn(`Agree ${p.agree || 0}`, p.my_vote === 1, () => vote(1))}
        {!p.mine && btn(`Disagree ${p.disagree || 0}`, p.my_vote === -1, () => vote(-1))}
        {p.mine && <span style={{ ...quiet(t), cursor: 'default' }}>{p.agree || 0} agree, {p.disagree || 0} disagree</span>}
        {!reply && btn(`Reply ${p.replies || 0}`, open, toggle)}
        {p.mine && btn('Delete', false, del, 'Delete this post')}
      </div>
      {msg && <p role="alert" style={{ margin: '4px 0 0 46px', fontSize: 13, color: t.loss }}>{msg}</p>}
      {open && (
        <div style={{ marginLeft: phone ? 12 : 46 }}>
          {replies == null && <p style={{ color: t.mute, fontSize: 13 }}>Loading replies</p>}
          {replies?.map((r) => (
            <Post key={r.id} t={t} phone={phone} p={r} me={me} reply
                  onPatch={(c) => setReplies((x) => x.map((y) => (y.id === r.id ? { ...y, ...c } : y)))}
                  onDelete={() => { setReplies((x) => x.filter((y) => y.id !== r.id)); onPatch({ replies: Math.max(0, (p.replies || 1) - 1) }); }} />
          ))}
          <div style={{ display: 'flex', gap: 8, paddingTop: 8 }}>
            <input aria-label="Reply" value={draft} onChange={(e) => setDraft(e.target.value.slice(0, 500))} placeholder="Reply"
                   onKeyDown={(e) => { if (e.key === 'Enter' && draft.trim()) sendReply(); }} style={{ ...field(t), padding: 8, fontSize: 14 }} />
            <button type="button" onClick={sendReply} disabled={!draft.trim()} style={{ ...solid(t), opacity: draft.trim() ? 1 : 0.5 }}>Reply</button>
          </div>
        </div>
      )}
    </article>
  );
}

// ---- side rail ---------------------------------------------------------------------------

function Rail({ t, onRoom }) {
  const [rail, setRail] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => get('/api/hub/rail').then(({ data }) => { if (alive && data) setRail(data); });
    load(); const x = setInterval(load, 60000);
    return () => { alive = false; clearInterval(x); };
  }, []);
  const row = { display: 'flex', justifyContent: 'space-between', gap: 10, padding: '9px 0', borderTop: `1px solid ${t.rule}`, fontSize: 14 };
  const rooms = (rail?.rooms || []).slice(0, 4);
  const [top, setTop] = useState(null);
  useEffect(() => { get('/api/hub/news?sort=top').then(({ data }) => setTop(data?.stories?.slice(0, 3) || [])); }, []);
  return (
    <aside style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 32 }}>
      <section>
        <div style={{ display: 'flex', alignItems: 'baseline' }}><h2 style={h2}>Top stories</h2>
          <Link to="/hub?tab=news" style={{ marginLeft: 'auto', fontSize: 13, color: t.mute }}>News</Link></div>
        <div style={{ marginTop: 6 }}>
          {top?.length === 0 && <p style={{ fontSize: 13, color: t.mute }}>No news fetched yet.</p>}
          {top?.map((s) => (
            <article key={s.id} style={{ padding: '9px 0', borderTop: `1px solid ${t.rule}` }}>
              <SourceLine t={t} s={s} />
              <h3 style={{ margin: '3px 0 0', fontSize: 14, fontWeight: 600, lineHeight: 1.35 }}>
                <a href={s.url} target="_blank" rel="noopener noreferrer" style={{ color: t.ink, textDecoration: 'none' }}>{s.title}</a></h3>
            </article>
          ))}
        </div>
      </section>
      <section>
        <h2 style={h2}>Busy rooms</h2>
        <div style={{ marginTop: 8 }}>
          {rooms.map((r) => (
            <button key={r.channel} type="button" onClick={() => onRoom({ kind: 'room', id: r.channel, name: `# ${r.channel}`, meta: `${r.today} messages today` })}
                    style={{ ...row, width: '100%', background: 'none', border: 0, borderTop: `1px solid ${t.rule}`, color: t.ink, font: `14px ${SANS}`, cursor: 'pointer', textAlign: 'left' }}>
              <span># {r.channel}</span>
              <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}>{r.active ? `${r.active} active` : r.today ? `${r.today} today` : 'quiet'}</span>
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2 style={h2}>Most posted</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          {rail && !rail.most.length && <span style={{ fontSize: 13, color: t.mute }}>No assets named in posts this week.</span>}
          {rail?.most.map((m) => (
            <Link key={m.symbol} to={`/trade?symbol=${m.symbol}`} style={{ fontFamily: MONO, fontSize: 13, color: t.ink, textDecoration: 'none',
                                                                          border: `1px solid ${t.line}`, borderRadius: 4, padding: '5px 9px' }}>{m.symbol} {m.n}</Link>
          ))}
        </div>
        <p style={{ margin: '8px 0 0', fontSize: 12, color: t.mute }}>Last 7 days: bull/bear posts, attached trades and $TICKER mentions.</p>
      </section>
    </aside>
  );
}

// ---- channels and groups -----------------------------------------------------------------

function Channels({ t, phone, onOpen }) {
  const [rail, setRail] = useState(null);
  const [groups, setGroups] = useState(null);
  const [form, setForm] = useState({ name: '', description: '', is_private: false });
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState(null);
  const load = useCallback(async () => {
    const [r, g] = await Promise.all([get('/api/hub/rail'), get('/api/hub/groups')]);
    if (r.data) setRail(r.data); if (g.data) setGroups(g.data);
  }, []);
  useEffect(() => { load(); }, [load]);

  const join = async (g) => {
    const { error } = await send('POST', `/api/groups/${g.id}/join`);
    if (error) { setMsg(errText(error)); return; }
    await load(); onOpen({ kind: 'group', id: g.id, name: g.name, meta: `Group, ${g.members + 1} members` });
  };
  const create = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setCreating(true); setMsg(null);
    const { data, error } = await send('POST', '/api/groups', { ...form, name: form.name.trim().slice(0, 60) });
    setCreating(false);
    if (error) { setMsg(errText(error)); return; }
    setForm({ name: '', description: '', is_private: false });
    await load(); onOpen({ kind: 'group', id: data.id, name: data.name, meta: data.is_private ? 'Private group, 1 member' : 'Group, 1 member' });
  };
  const row = { display: 'flex', alignItems: 'center', gap: 12, padding: '11px 0', borderTop: `1px solid ${t.rule}` };
  const mine = (groups || []).filter((g) => g.is_member);
  const invited = (groups || []).filter((g) => !g.is_member && g.invite_id);
  const others = (groups || []).filter((g) => !g.is_member && !g.invite_id);
  const groupRow = (g, action) => (
    <div key={g.id} style={row}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{g.name} {g.is_private && <span style={{ fontSize: 12, color: t.mute, fontWeight: 400 }}>private</span>}</div>
        <div style={{ fontSize: 13, color: t.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {g.members} member{g.members === 1 ? '' : 's'}{g.last_at ? `, last message ${ago(g.last_at)}` : ''}{g.description ? `. ${g.description}` : ''}
        </div>
      </div>
      {action}
    </div>
  );
  return (
    <div style={{ display: 'flex', gap: 48, paddingTop: 22, flexWrap: 'wrap' }}>
      <section style={{ flex: '1 1 300px', minWidth: 0 }}>
        <h2 style={h2}>Channels</h2>
        <p style={{ margin: '4px 0 8px', fontSize: 13, color: t.mute }}>Open rooms anyone signed in can read and post in.</p>
        {(rail?.rooms || []).map((r) => (
          <div key={r.channel} style={row}>
            <span style={{ flex: 1, fontWeight: 600 }}># {r.channel}</span>
            <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}>{r.today} today</span>
            <button type="button" onClick={() => onOpen({ kind: 'room', id: r.channel, name: `# ${r.channel}`, meta: `${r.today} messages today` })} style={ghost(t)}>Open</button>
          </div>
        ))}
      </section>
      <section style={{ flex: '2 1 420px', minWidth: 0 }}>
        <h2 style={h2}>Groups</h2>
        {msg && <p role="alert" style={{ color: t.loss, fontSize: 13 }}>{msg}</p>}
        {groups == null && <p style={{ color: t.mute }}>Loading</p>}
        {invited.length > 0 && <div style={{ fontSize: 12, color: t.mute, marginTop: 12 }}>Invited</div>}
        {invited.map((g) => groupRow(g, <button type="button" onClick={() => join(g)} style={solid(t)}>Accept</button>))}
        {mine.length > 0 && <div style={{ fontSize: 12, color: t.mute, marginTop: 12 }}>Yours</div>}
        {mine.map((g) => groupRow(g, <button type="button" onClick={() => onOpen({ kind: 'group', id: g.id, name: g.name, meta: `${g.is_private ? 'Private group' : 'Group'}, ${g.members} members` })} style={ghost(t)}>Open</button>))}
        {others.length > 0 && <div style={{ fontSize: 12, color: t.mute, marginTop: 12 }}>Open to join</div>}
        {others.map((g) => groupRow(g, <button type="button" onClick={() => join(g)} style={ghost(t)}>Join</button>))}
        <form onSubmit={create} style={{ marginTop: 24, borderTop: `1px solid ${t.line}`, paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 520 }}>
          <div style={{ fontWeight: 600 }}>Create a group</div>
          <input aria-label="Group name" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={field(t)} />
          <input aria-label="What it is for" placeholder="What it is for (optional)" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value.slice(0, 200) })} style={field(t)} />
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
            <input type="checkbox" checked={form.is_private} onChange={(e) => setForm({ ...form, is_private: e.target.checked })} />
            Private: only people you invite can join
          </label>
          <button type="submit" disabled={creating || !form.name.trim()} style={{ ...solid(t), alignSelf: 'flex-start', opacity: creating || !form.name.trim() ? 0.5 : 1 }}>
            {creating ? 'Creating' : 'Create group'}</button>
        </form>
      </section>
    </div>
  );
}

// ---- people ----------------------------------------------------------------------------------

function People({ t, phone, onDm }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let alive = true;
    const x = setTimeout(() => get(`/api/hub/people?q=${encodeURIComponent(q.trim())}`).then(({ data }) => { if (alive) setRows(data || []); }), 250);
    return () => { alive = false; clearTimeout(x); };
  }, [q]);
  const follow = async (p) => {
    const on = !p.following;
    setRows((r) => r.map((x) => (x.id === p.id ? { ...x, following: on, followers: x.followers + (on ? 1 : -1) } : x)));
    const { error } = await send(on ? 'POST' : 'DELETE', `/api/users/${p.id}/follow`);
    if (error) setRows((r) => r.map((x) => (x.id === p.id ? { ...x, following: !on, followers: x.followers + (on ? -1 : 1) } : x)));
  };
  return (
    <section style={{ paddingTop: 22, maxWidth: 760 }}>
      <label style={{ display: 'block', fontSize: 12, color: t.mute }}>Find a trader
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="username" autoComplete="off" spellCheck={false} style={{ ...field(t), marginTop: 6 }} />
      </label>
      <h2 style={{ ...h2, marginTop: 22 }}>{q.trim() ? 'Results' : 'Suggested'}</h2>
      {!q.trim() && <p style={{ margin: '4px 0 0', fontSize: 13, color: t.mute }}>The most-followed traders you do not follow yet.</p>}
      {rows == null && <p style={{ color: t.mute }}>Loading</p>}
      {rows?.length === 0 && <p style={{ color: t.mute }}>No one matches.</p>}
      <div style={{ marginTop: 8 }}>
        {rows?.map((p) => (
          <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 0', borderTop: `1px solid ${t.rule}`, flexWrap: phone ? 'wrap' : 'nowrap' }}>
            <Avatar t={t} name={p.username} url={p.avatar_url} size={36} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div><Link to={`/u/${encodeURIComponent(p.username)}`} style={{ fontWeight: 600, color: t.ink, textDecoration: 'none' }}>{p.username}</Link> {p.follows_you && <span style={{ fontSize: 12, color: t.mute, fontWeight: 400 }}>follows you</span>}</div>
              <div style={{ fontSize: 13, color: t.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {p.followers} follower{p.followers === 1 ? '' : 's'}{p.bio ? `. ${p.bio}` : ''}</div>
            </div>
            <button type="button" onClick={() => follow(p)} style={p.following ? ghost(t) : { ...solid(t), minHeight: 36, padding: '6px 12px', fontSize: 13 }}>{p.following ? 'Following' : 'Follow'}</button>
            <button type="button" onClick={() => onDm(p)} style={ghost(t)}>Message</button>
          </div>
        ))}
      </div>
    </section>
  );
}

// ---- chat drawer: rooms, groups and direct messages --------------------------------------------

function ChatDrawer({ t, phone, me, state, setState, unread, setUnread, onBrowse, onPeople }) {
  const [tab, setTab] = useState('rooms');
  const [rooms, setRooms] = useState([]);
  const [groups, setGroups] = useState([]);
  const [inbox, setInbox] = useState(null);
  const [findQ, setFindQ] = useState(null);       // null = not searching
  const [found, setFound] = useState([]);
  const th = state.thread;

  const loadLists = useCallback(async () => {
    const [r, g, d] = await Promise.all([get('/api/hub/rail'), get('/api/hub/groups'), get('/api/dm')]);
    if (r.data) setRooms(r.data.rooms);
    if (g.data) setGroups(g.data.filter((x) => x.is_member));
    if (d.data) { setInbox(d.data); setUnread(d.data.reduce((s, x) => s + (x.unread || 0), 0)); }
  }, [setUnread]);
  useEffect(() => { if (state.open && !th) loadLists(); }, [state.open, th, loadLists]);
  useEffect(() => { if (th?.kind === 'dm') setTab('dms'); else if (th) setTab('rooms'); }, [th]);
  useEffect(() => {
    if (findQ == null || !findQ.trim()) { setFound([]); return undefined; }
    const x = setTimeout(() => get(`/api/hub/people?q=${encodeURIComponent(findQ.trim())}`).then(({ data }) => setFound(data || [])), 250);
    return () => clearTimeout(x);
  }, [findQ]);

  const open = (thread) => { setFindQ(null); setState({ open: true, thread }); };
  const close = () => setState({ open: false, thread: null });

  if (!state.open) {
    return (
      <button type="button" onClick={() => setState({ open: true, thread: null })} aria-label={`Open chat${unread ? `, ${unread} unread` : ''}`}
              style={{ position: 'fixed', right: phone ? 16 : 28, bottom: phone ? 84 : 28, zIndex: 40, ...solid(t), minHeight: 46, padding: '10px 18px',
                       boxShadow: '0 6px 18px rgba(0,0,0,0.18)', display: 'flex', gap: 8, alignItems: 'center' }}>
        Chat {unread > 0 && <span style={{ background: t.brand, color: '#111317', borderRadius: 9, padding: '0 6px', font: `600 11px ${MONO}` }}>{unread}</span>}
      </button>
    );
  }

  const panel = phone
    ? { position: 'fixed', inset: 0, zIndex: 50 }
    : { position: 'fixed', right: 28, bottom: 28, width: 380, height: 'min(560px, calc(100vh - 120px))', zIndex: 50, borderRadius: 6, border: `1px solid ${t.ink}`,
        boxShadow: '0 10px 30px rgba(0,0,0,0.2)' };
  const item = { display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '11px 14px', border: 0, borderBottom: `1px solid ${t.rule}`,
                 background: 'transparent', color: t.ink, font: `14px ${SANS}`, textAlign: 'left', cursor: 'pointer', minHeight: 48 };
  const seg = (k, label) => (
    <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setFindQ(null); }}
            style={{ background: tab === k ? t.btnBg : 'transparent', color: tab === k ? t.btnFg : t.mute, border: 0, padding: '6px 12px', font: `13px ${SANS}`, minHeight: 32, cursor: 'pointer' }}>{label}</button>
  );

  return (
    <section aria-label="Chat" style={{ ...panel, background: t.surface, display: 'flex', flexDirection: 'column', fontFamily: SANS, color: t.ink }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: `1px solid ${t.line}` }}>
        {th ? (
          <>
            <button type="button" onClick={() => setState({ open: true, thread: null })} style={quiet(t)}>{'←'} Back</button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{th.name}</div>
              <div style={{ fontSize: 12, color: t.mute }}>{th.meta}</div>
            </div>
            {th.kind === 'group' && (
              <button type="button" onClick={async () => { await send('DELETE', `/api/groups/${th.id}/leave`); setState({ open: true, thread: null }); }} style={ghost(t)}>Leave</button>
            )}
          </>
        ) : (
          <div role="tablist" aria-label="Chat type" style={{ display: 'flex', border: `1px solid ${t.line}`, borderRadius: 4, overflow: 'hidden', flex: 1, maxWidth: 220 }}>
            {seg('rooms', 'Rooms')}{seg('dms', `Direct${unread ? ` (${unread})` : ''}`)}
          </div>
        )}
        <button type="button" onClick={close} aria-label="Close chat" style={{ ...quiet(t), marginLeft: th ? 0 : 'auto', color: t.ink }}>Close</button>
      </div>

      {th ? <Thread key={`${th.kind}:${th.id}`} t={t} me={me} th={th} onRead={() => loadLists()} /> : (
        <>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {tab === 'rooms' && (
              <>
                {rooms.map((r) => (
                  <button key={r.channel} type="button" onClick={() => open({ kind: 'room', id: r.channel, name: `# ${r.channel}`, meta: `Channel, ${r.today} messages today` })} style={item}>
                    <span style={{ flex: 1 }}><span style={{ fontWeight: 600 }}># {r.channel}</span><br /><span style={{ fontSize: 12, color: t.mute }}>Channel{r.active ? `, ${r.active} active` : ''}</span></span>
                  </button>
                ))}
                {groups.map((g) => (
                  <button key={g.id} type="button" onClick={() => open({ kind: 'group', id: g.id, name: g.name, meta: `${g.is_private ? 'Private group' : 'Group'}, ${g.members} members` })} style={item}>
                    <span style={{ flex: 1 }}><span style={{ fontWeight: 600 }}>{g.name}</span><br /><span style={{ fontSize: 12, color: t.mute }}>{g.is_private ? 'Private group' : 'Group'}, {g.members} members</span></span>
                    {g.last_at && <span style={{ fontFamily: MONO, fontSize: 11, color: t.mute }}>{ago(g.last_at)}</span>}
                  </button>
                ))}
              </>
            )}
            {tab === 'dms' && findQ == null && (
              <>
                {inbox == null && <p style={{ padding: 14, color: t.mute }}>Loading</p>}
                {inbox?.length === 0 && <p style={{ padding: 14, color: t.mute }}>No messages yet.</p>}
                {inbox?.map((d) => (
                  <button key={d.user_id} type="button" onClick={() => open({ kind: 'dm', id: d.user_id, name: d.username,
                    meta: d.following && d.follows_you ? 'You follow each other' : d.following ? 'You follow them' : d.follows_you ? 'Follows you' : 'Direct message' })} style={item}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ fontWeight: d.unread ? 600 : 500 }}>{d.username}</span><br />
                      <span style={{ fontSize: 12, color: t.mute, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.from_me ? 'You: ' : ''}{d.message}</span>
                    </span>
                    {d.unread > 0 ? <span style={{ background: t.brand, color: '#111317', borderRadius: 9, padding: '0 6px', font: `600 11px ${MONO}` }}>{d.unread}</span>
                      : <span style={{ fontFamily: MONO, fontSize: 11, color: t.mute }}>{ago(d.created_at)}</span>}
                  </button>
                ))}
              </>
            )}
            {tab === 'dms' && findQ != null && (
              <div style={{ padding: 12 }}>
                <input autoFocus aria-label="Find a person" value={findQ} onChange={(e) => setFindQ(e.target.value)} placeholder="username" style={field(t)} />
                {found.map((p) => (
                  <button key={p.id} type="button" onClick={() => open({ kind: 'dm', id: p.id, name: p.username, meta: 'Direct message' })} style={{ ...item, padding: '10px 2px' }}>
                    <span style={{ fontWeight: 600 }}>{p.username}</span>
                    <span style={{ fontSize: 12, color: t.mute }}>{p.followers} followers</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, padding: 10, borderTop: `1px solid ${t.line}` }}>
            {tab === 'rooms' ? (
              <button type="button" onClick={onBrowse} style={{ ...ghost(t), flex: 1 }}>Browse channels and groups</button>
            ) : (
              <>
                <button type="button" onClick={() => setFindQ(findQ == null ? '' : null)} style={{ ...solid(t), flex: 1 }}>{findQ == null ? 'New message' : 'Cancel'}</button>
                <button type="button" onClick={onPeople} style={{ ...ghost(t), flex: 1 }}>Find people</button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function Thread({ t, me, th, onRead }) {
  const [msgs, setMsgs] = useState(null);
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState(null);
  const end = useRef(null);
  const path = th.kind === 'room' ? `/api/chat/${encodeURIComponent(th.id)}` : th.kind === 'group' ? `/api/groups/${th.id}/messages` : `/api/dm/${th.id}`;

  const load = useCallback(async () => {
    const { data, error } = await get(th.kind === 'dm' ? `${path}?limit=100` : path);
    if (error) { setErr(errText(error)); return; }
    setMsgs([...(data || [])].reverse().map((m) => ({
      id: m.id, at: m.created_at, text: m.message, img: m.image_url || null,
      who: th.kind === 'dm' ? (m.sender_id === me?.id ? 'You' : th.name) : (m.username === me?.username ? 'You' : m.username),
    })));
  }, [path, th.kind, th.name, me?.id, me?.username]);

  useEffect(() => {
    load();
    if (th.kind === 'dm') send('POST', `/api/dm/${th.id}/read`).then(onRead);
    const x = setInterval(load, 5000);
    return () => clearInterval(x);
  }, [load, th.kind, th.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs?.length]);

  // Pictures and GIFs go in direct messages only (rooms and groups are text).
  const a = useAttach();
  const canPic = th.kind === 'dm';
  const ready = !!draft.trim() || (canPic && !!a.url);
  const post = async () => {
    const text = draft.trim();
    if (!ready) return;
    setDraft('');
    const body = { message: text.slice(0, 1000) };
    if (canPic && a.url) body.image_url = a.url;
    const { error } = await send('POST', path, body);
    if (error) { setErr(errText(error)); setDraft(text); return; }
    setErr(null); a.clear(); load();
  };

  return (
    <>
      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {msgs == null && !err && <p style={{ color: t.mute }}>Loading</p>}
        {msgs?.length === 0 && <p style={{ color: t.mute }}>No messages yet. Say hello.</p>}
        {msgs?.map((m) => (
          <div key={m.id}>
            <span style={{ fontWeight: 600, fontSize: 13 }}>{m.who}</span> <span style={{ fontFamily: MONO, fontSize: 11, color: t.mute }}>{ago(m.at)}</span>
            {m.text && <div style={{ fontSize: 14, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.text}</div>}
            {m.img && <div style={{ marginTop: 4 }}><Picture t={t} url={m.img} maxH={220} /></div>}
          </div>
        ))}
        <div ref={end} />
      </div>
      {(err || a.err) && <p role="alert" style={{ margin: 0, padding: '0 14px 6px', fontSize: 13, color: t.loss }}>{err || a.err}</p>}
      {canPic && a.url && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 10px 0', borderTop: `1px solid ${t.line}` }}>
          <Picture t={t} url={a.url} maxH={90} />
          <button type="button" onClick={a.clear} style={quiet(t)}>Remove</button>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, padding: 10, borderTop: canPic && a.url ? 0 : `1px solid ${t.line}` }}>
        {canPic && <AttachButton t={t} a={a} style={{ padding: '7px 10px', whiteSpace: 'nowrap' }} />}
        <input aria-label="Message" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Message"
               onKeyDown={(e) => { if (e.key === 'Enter') post(); }} style={{ ...field(t), padding: 9, fontSize: 14 }} />
        <button type="button" onClick={post} disabled={!ready || a.busy} style={{ ...solid(t), opacity: ready && !a.busy ? 1 : 0.5 }}>Send</button>
      </div>
    </>
  );
}

// ---- news -------------------------------------------------------------------------------------
// Fetched on the server by the price feeder (Finnhub) and grouped into stories
// by routes/hub.js. Headlines link to the publisher; nothing is rewritten.

function SourceLine({ t, s }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.mute }}>
      {s.outlets > 1
        ? <span>{s.outlets} outlets</span>
        : <span style={{ fontFamily: MONO, fontSize: 11, border: `1px dashed ${t.ink}`, color: t.ink, borderRadius: 3, padding: '0 6px' }}>Single source</span>}
      <span>{s.source}</span>
      {s.symbols.slice(0, 3).map((x) => <span key={x} style={{ fontFamily: MONO }}>{x}</span>)}
      <span>{ago(s.last_at)}</span>
    </div>
  );
}

export function News({ t, phone }) {
  const [scope, setScope] = useState('all');
  const [symbol, setSymbol] = useState('');
  const [sort, setSort] = useState('top');
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [symbols, setSymbols] = useState([]);
  const [open, setOpen] = useState({});

  useEffect(() => { get('/api/markets').then(({ data: d }) => setSymbols((d?.assets || d || []).map((a) => a.symbol).filter(Boolean).sort())); }, []);
  useEffect(() => {
    let alive = true;
    setData(null); setErr(null);
    const q = symbol ? `symbol=${symbol}` : `scope=${scope}`;
    get(`/api/hub/news?${q}&sort=${sort}`).then(({ data: d, error }) => {
      if (!alive) return;
      if (d) setData(d); else setErr(errText(error));
    });
    return () => { alive = false; };
  }, [scope, symbol, sort]);

  const pill = (on) => ({ background: on ? t.btnBg : 'transparent', color: on ? t.btnFg : t.mute, border: 0, borderRadius: 3, padding: '5px 11px',
                          font: `13px ${SANS}`, minHeight: 32, cursor: 'pointer' });
  return (
    <div style={{ paddingTop: 20, maxWidth: 860 }}>
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <div role="group" aria-label="Which news" style={{ display: 'flex', gap: 2 }}>
          {[['all', 'All'], ['crypto', 'Crypto'], ['stocks', 'Stocks']].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={!symbol && scope === k} onClick={() => { setSymbol(''); setScope(k); }} style={pill(!symbol && scope === k)}>{label}</button>
          ))}
        </div>
        <select aria-label="One asset" value={symbol} onChange={(e) => setSymbol(e.target.value)}
                style={{ ...field(t), width: 'auto', padding: '6px 10px', font: `13px ${MONO}` }}>
          <option value="">Any asset</option>
          {symbols.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <div role="group" aria-label="Order" style={{ display: 'flex', gap: 2, marginLeft: phone ? 0 : 'auto' }}>
          {[['top', 'Most covered'], ['latest', 'Latest']].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)} style={pill(sort === k)}>{label}</button>
          ))}
        </div>
      </div>
      {err && <p style={{ color: t.loss }}>Could not load news: {err}</p>}
      {!data && !err && <p style={{ color: t.mute }}>Loading</p>}
      {data?.stories.length === 0 && <p style={{ color: t.mute, padding: '18px 0' }}>No stories {symbol ? `naming ${symbol} in the last 3 days` : 'in the last 48 hours'}.</p>}
      <div style={{ marginTop: 10 }}>
        {data?.stories.map((s) => (
          <article key={s.id} style={{ padding: '14px 0', borderTop: `1px solid ${t.rule}` }}>
            <SourceLine t={t} s={s} />
            <h3 style={{ margin: '4px 0 0', fontFamily: SANS, fontSize: phone ? 16 : 18, fontWeight: 600, lineHeight: 1.35 }}>
              <a href={s.url} target="_blank" rel="noopener noreferrer" style={{ color: t.ink, textDecoration: 'none' }}>{s.title}</a>
            </h3>
            {s.summary && (
              <p style={{ margin: '6px 0 0', fontSize: 14, color: t.mute, lineHeight: 1.5, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{s.summary}</p>
            )}
            <div style={{ display: 'flex', gap: 14, marginTop: 6, flexWrap: 'wrap', alignItems: 'baseline' }}>
              {s.symbols.map((x) => <Link key={x} to={`/trade?symbol=${x}`} style={{ fontFamily: MONO, fontSize: 12, color: t.ink }}>Trade {x}</Link>)}
              {s.sources.length > 1 && (
                <button type="button" onClick={() => setOpen({ ...open, [s.id]: !open[s.id] })} aria-expanded={!!open[s.id]} style={quiet(t)}>
                  {open[s.id] ? 'Hide coverage' : `Also covered by ${s.sources.slice(1).map((x) => x.source).join(', ')}`}
                </button>
              )}
            </div>
            {open[s.id] && (
              <ul style={{ margin: '6px 0 0', padding: 0, listStyle: 'none', fontSize: 13 }}>
                {s.sources.map((x) => (
                  <li key={x.url} style={{ padding: '5px 0', borderTop: `1px dashed ${t.rule}` }}>
                    <span style={{ color: t.mute }}>{x.source}, {ago(x.published_at)}: </span>
                    <a href={x.url} target="_blank" rel="noopener noreferrer" style={{ color: t.ink }}>{x.headline}</a>
                  </li>
                ))}
              </ul>
            )}
          </article>
        ))}
      </div>
      {data && (
        <p style={{ fontSize: 12, color: t.mute, borderTop: `1px solid ${t.line}`, paddingTop: 10, marginTop: 10 }}>
          News from {data.provider}, fetched on the Plutus server every 20 minutes{data.fetched_at ? ` (last fetch ${ago(data.fetched_at) === 'now' ? 'just now' : `${ago(data.fetched_at)} ago`})` : ''}.
          Stories group articles whose headlines match; "Single source" means only one outlet has it so far. Headlines link to the publisher.
        </p>
      )}
    </div>
  );
}
