import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { get } from '@/v3/api';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import useBackgroundChecks from '@/v3/useBackgroundChecks';
import {
  getCompetition, getMyEntry, getLeaderboard, getPot, getReplayChart, joinCompetition,
} from '@/services/competitionService';
import {
  When, ReplayClock, Ticket, ERR, span, usd, pct, tone, cr, pxFmt, solid, h2, FORMAT, rulesFor,
  useNow, UP, DOWN, DASH,
} from '@/pages/CompetePage';

// The play page for one competition (/compete/:id).

export default function CompetePlayPage() {
  useBackgroundChecks();
  return <V3Frame title="Compete">{({ t, narrow }) => <Play t={t} phone={narrow} />}</V3Frame>;
}

function Play({ t, phone }) {
  const { id } = useParams();
  const { user } = useAuth();
  const me = user?.username;
  const navigate = useNavigate();
  const [c, setC] = useState(null);
  const [err, setErr] = useState(null);
  const [entry, setEntry] = useState(undefined);       // undefined = loading, null = not entered
  const [board, setBoard] = useState([]);
  const [pot, setPot] = useState(null);
  const [feed, setFeed] = useState([]);
  const [sel, setSel] = useState(null);                 // { sym, quote } from the ticket
  const [joining, setJoining] = useState(false);
  const [note, setNote] = useState(null);

  const loadComp = useCallback(async () => {
    const r = await getCompetition(id);
    if (r.data) setC(r.data); else setErr(r.error?.status === 404 ? 'not_found' : r.error?.error || 'could not load');
  }, [id]);
  const loadEntry = useCallback(async () => { const r = await getMyEntry(id); setEntry(r.data || null); }, [id]);
  const loadBoard = useCallback(async () => {
    const [b, p] = await Promise.all([getLeaderboard(id), getPot(id)]);
    setBoard(b.data || []); if (p.data) setPot(p.data);
  }, [id]);
  const loadFeed = useCallback(async () => { const r = await get(`/api/competitions/${id}/feed`); if (r.data) setFeed(r.data.items || []); }, [id]);

  useEffect(() => {
    loadComp(); loadEntry(); loadBoard(); loadFeed();
    const a = setInterval(loadComp, 60000), b = setInterval(loadBoard, 60000), f = setInterval(loadFeed, 15000);
    return () => { clearInterval(a); clearInterval(b); clearInterval(f); };
  }, [loadComp, loadEntry, loadBoard, loadFeed]);

  const onSym = useCallback((sym, quote) => setSel({ sym, quote }), []);

  if (err) {
    return <p style={{ padding: '40px 0', fontFamily: SANS, color: t.loss }}>
      {err === 'not_found' ? 'That competition does not exist, or it is a private duel you are not in.' : `Could not load the competition: ${err}`}{' '}
      <Link to="/compete" style={{ color: t.ink }}>Back to Compete</Link>
    </p>;
  }
  if (!c || entry === undefined) return <p style={{ padding: '40px 0', fontFamily: SANS, color: t.mute }}>Loading the game</p>;

  const now = Date.now();
  const running = c.status === 'RUNNING' && new Date(c.ends_at) > now;
  const closed = c.status === 'CLOSED' || new Date(c.ends_at) <= now;
  const mine = board.find((r) => r.username === me);
  const holdings = entry?.holdings || [];
  const cash = Number(entry?.entry?.cash || 0);
  const value = entry ? cash + holdings.reduce((s, h) => s + Number(h.quantity) * Number(h.last_price || 0), 0) : null;
  const start = Number(c.starting_balance);

  const join = async () => {
    setJoining(true); setNote(null);
    const { error } = await joinCompetition(c.id);
    setJoining(false);
    if (error) {
      setNote(error.error === 'insufficient_credits' ? `Entry costs ${cr(error.entry_fee)} and you have ${cr(error.balance)}.` : ERR[error.error] || 'Could not join. Try again.');
      return;
    }
    loadEntry(); loadBoard(); loadFeed();
  };

  const stat = (k, v, color) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ fontSize: 12, color: t.mute }}>{k}</span>
      <span style={{ fontFamily: MONO, fontSize: phone ? 15 : 17, color: color || t.ink }}>{v}</span>
    </div>
  );

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 56 }}>
      <div style={{ paddingTop: phone ? 12 : 18 }}>
        <button type="button" onClick={() => navigate(`/compete?c=${c.id}`)}
                style={{ background: 'none', border: 0, padding: 0, font: '13px ' + SANS, color: t.mute, cursor: 'pointer', minHeight: 32 }}>
          {'←'} Compete
        </button>
      </div>

      {/* title + clock */}
      <section style={{ display: 'flex', alignItems: 'flex-end', gap: 24, flexWrap: 'wrap', paddingBottom: 16, borderBottom: `1px solid ${t.line}` }}>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ fontSize: 13, color: t.mute }}>{FORMAT[c.format]}{c.format !== 'DUEL' && <>: {rulesFor(c)}</>}</div>
          <h1 style={{ margin: '2px 0 0', fontFamily: COND, fontWeight: 600, fontSize: phone ? 28 : 40, lineHeight: 1.1 }}>
            {c.name}
          </h1>
        </div>
        <div style={{ textAlign: phone ? 'left' : 'right' }}>
          <div style={{ fontSize: 12, color: t.mute }}>{closed ? 'Finished' : new Date(c.starts_at) > now ? 'Starts in' : 'Ends in'}</div>
          <div style={{ fontFamily: MONO, fontWeight: 500, fontSize: phone ? 28 : 40, lineHeight: 1.1 }}>
            {closed ? new Date(c.ends_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : <Clock c={c} />}
          </div>
        </div>
      </section>

      {c.format === 'REPLAY' && <ReplayClock t={t} c={c} />}

      {/* you */}
      {entry ? (
        <section style={{ display: 'flex', gap: phone ? 18 : 40, flexWrap: 'wrap', alignItems: 'flex-end', padding: '16px 0', borderBottom: `1px solid ${t.line}` }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontFamily: COND, fontWeight: 700, fontSize: phone ? 44 : 56, lineHeight: 0.9 }}>{mine ? `#${mine.rank}` : DASH}</span>
            <span style={{ fontFamily: COND, fontSize: 18, color: t.mute }}>{mine ? `of ${board.length}` : 'rank after the next snapshot'}</span>
            {mine && Number(mine.rank_change) !== 0 && mine.rank_change != null && (
              <span style={{ fontFamily: MONO, fontSize: 13, color: mine.rank_change > 0 ? t.gain : t.loss }}>{mine.rank_change > 0 ? UP : DOWN} {Math.abs(mine.rank_change)}</span>
            )}
          </div>
          {stat('Value', usd(value))}
          {stat('Return', pct(((value - start) / start) * 100), tone(value - start, t))}
          {stat('Cash', usd(cash))}
          {c.format !== 'DUEL' && pot && stat(pot.settled ? 'Paid out' : 'Prize pool', cr(pot.pot))}
        </section>
      ) : (
        <section style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', padding: '16px 0', borderBottom: `1px solid ${t.line}` }}>
          {closed ? <span style={{ color: t.mute }}>This one has finished. You did not take part.</span> : (
            <>
              <span style={{ flex: '1 1 300px', fontSize: 15 }}>
                {c.format === 'DUEL' && c.invited_me ? `${c.created_by_name} challenged you.` : `You get a separate ${usd(start)} wallet for this game. Your main portfolio is not touched.`}
                {Number(c.entry_fee) > 0 && <> Entry costs {cr(c.entry_fee)}.</>}
              </span>
              <button type="button" onClick={join} disabled={joining} style={{ ...solid(t), minHeight: 48, padding: '12px 26px', fontSize: 16, opacity: joining ? 0.6 : 1 }}>
                {joining ? 'Joining' : c.format === 'DUEL' && c.invited_me ? 'Accept challenge' : Number(c.entry_fee) > 0 ? `Join for ${Number(c.entry_fee)} credits` : 'Join'}
              </button>
            </>
          )}
          {note && <p role="alert" style={{ margin: 0, width: '100%', color: t.loss, fontSize: 14 }}>{note}</p>}
        </section>
      )}
      {entry?.entry?.suspended_at && (
        <p role="alert" style={{ margin: '14px 0 0', padding: '10px 12px', border: `1px solid ${t.loss}`, borderRadius: 4, fontSize: 14 }}>
          <strong>Your entry is suspended.</strong> {entry.entry.suspended_reason || 'Contact support for details.'} New orders are refused.
        </p>
      )}

      <div style={{ display: 'flex', gap: 40, paddingTop: 20, flexWrap: 'wrap' }}>
        <div style={{ flex: '999 1 600px', minWidth: 0 }}>
          {sel?.sym && <PlayChart t={t} phone={phone} c={c} sym={sel.sym} quote={sel.quote} />}
          {entry && running && !entry.entry?.suspended_at ? (
            <Ticket t={t} phone={phone} c={c} entry={entry} rank={mine?.rank} onSym={onSym}
                    onTraded={() => { loadEntry(); loadFeed(); }} />
          ) : (
            <>
              {!sel && <QuotePicker t={t} c={c} onSym={onSym} />}
              <p style={{ color: t.mute, marginTop: 14 }}>
                {closed ? <>The final standings are on <Link to={`/compete?c=${c.id}`} style={{ color: t.ink }}>Compete</Link>.</>
                  : !entry ? 'Join to trade. Everyone starts with the same money and gets the same prices.'
                  : c.status === 'OPEN' ? <>Trading opens when it starts, in <When c={c} prefix={false} />. You are in.</>
                  : 'Trading is paused for your entry.'}
              </p>
            </>
          )}
        </div>
        <div style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 28 }}>
          <MiniBoard t={t} board={board} me={me} paid={pot?.settled ? 0 : pot?.projected?.length || 0} />
          <Feed t={t} items={feed} />
        </div>
      </div>
    </div>
  );
}

/** The big countdown: to the start while OPEN, to the end while running. */
function Clock({ c }) {
  const now = useNow(1000);
  const s = +new Date(c.starts_at), e = +new Date(c.ends_at);
  return <>{span(s > now ? s - now : e - now)}</>;
}

/** Before you can trade, the chart still needs an asset: pick the first quote. */
function QuotePicker({ c, onSym }) {
  useEffect(() => {
    let alive = true;
    get(`/api/competitions/${c.id}/quotes`).then(({ data }) => {
      const q = data?.quotes?.find((x) => x.symbol === 'BTC') || data?.quotes?.[0];
      if (alive && q) onSym(q.symbol, q);
    });
    return () => { alive = false; };
  }, [c.id, onSym]);
  return null;
}

/** The selected asset since the game began, with the starting price dashed. */
function PlayChart({ t, phone, c, sym, quote }) {
  const replay = c.format === 'REPLAY';
  const [rows, setRows] = useState(null);
  const durH = (new Date(c.ends_at) - new Date(c.starts_at)) / 36e5;
  const tf = durH <= 26 ? '1D' : durH <= 24 * 8 ? '5D' : '1M';
  useEffect(() => {
    let alive = true;
    setRows(null);
    const load = async () => {
      const r = replay ? await getReplayChart(c.id, sym) : await get(`/api/charts/${encodeURIComponent(sym)}?timeframe=${tf}`);
      if (!alive) return;
      setRows((r.data?.ohlcv || []).map((x) => ({ t: x.timestamp ?? Date.parse(x.time), v: Number(x.close) })).filter((x) => Number.isFinite(x.v)));
    };
    load();
    const id = setInterval(load, replay ? 15000 : 60000);
    return () => { alive = false; clearInterval(id); };
  }, [c.id, sym, replay, tf]);

  const pts = useMemo(() => {
    if (!rows) return [];
    let p = rows;
    if (!replay) {
      // Only the part since the game started, when there is enough of it.
      const since = rows.filter((x) => x.t >= new Date(c.starts_at).getTime() - 36e5);
      if (since.length >= 2) p = since;
    }
    const live = Number(quote?.price);
    return Number.isFinite(live) ? [...p, { t: replay ? (p.at(-1)?.t ?? Date.now()) + 1 : Date.now(), v: live }] : p;
  }, [rows, quote, replay, c.starts_at]);

  const H = phone ? 200 : 280;
  const now = Number(quote?.price);
  const base = pts[0]?.v;
  const chg = Number.isFinite(now) && base ? ((now - base) / base) * 100 : null;
  const head = (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, flexWrap: 'wrap' }}>
      <h2 style={{ ...h2, fontSize: 20 }}>{sym}</h2>
      <span style={{ fontFamily: MONO, fontSize: phone ? 20 : 26 }}>{pxFmt(now)}</span>
      {chg != null && <span style={{ fontFamily: MONO, fontSize: 14, color: tone(chg, t) }}>{chg > 0 ? UP : chg < 0 ? DOWN : ''} {Math.abs(chg).toFixed(2)}% {replay ? 'since the replay began' : 'in this game'}</span>}
    </div>
  );
  if (pts.length < 2) {
    return <div style={{ marginBottom: 8 }}>{head}<div style={{ height: H, display: 'grid', placeItems: 'center', color: t.mute, fontSize: 14 }}>{rows ? 'Not enough price history yet.' : 'Loading chart'}</div></div>;
  }
  const W = 800, PAD = 10;
  const vals = pts.map((p) => p.v);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const s0 = hi - lo || hi * 0.01; lo -= s0 * 0.08; hi += s0 * 0.08;
  const t0 = pts[0].t, t1 = pts.at(-1).t;
  const x = (v) => ((v - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v) => PAD + ((hi - v) / (hi - lo)) * (H - 2 * PAD);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const last = pts.at(-1);
  return (
    <div style={{ marginBottom: 8 }}>
      {head}
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
           aria-label={`${sym} ${replay ? 'over the replay so far' : 'during this game'}: from ${pxFmt(base)} to ${pxFmt(last.v)}`}
           style={{ width: '100%', height: H, display: 'block', marginTop: 8 }}>
        <line x1="0" y1={y(base)} x2={W} y2={y(base)} stroke={t.mute} strokeDasharray="3 5" vectorEffect="non-scaling-stroke" />
        <path d={d} fill="none" stroke={t.ink} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <circle cx={x(last.t)} cy={y(last.v)} r="4" fill={t.ink} />
      </svg>
      <div style={{ fontSize: 12, color: t.mute }}>Dashed line: {replay ? 'price when the replay began' : 'price when this game started'}, {pxFmt(base)}.</div>
    </div>
  );
}

function MiniBoard({ t, board, me, paid }) {
  const mine = board.find((r) => r.username === me);
  let rows = board.slice(0, 5);
  if (mine && mine.rank > 5) rows = [...rows, mine];
  return (
    <section>
      <h2 style={h2}>Standings</h2>
      <div style={{ marginTop: 8, fontSize: 14 }}>
        {!board.length && <p style={{ margin: 0, padding: '9px 0', borderTop: `1px solid ${t.rule}`, color: t.mute }}>Places appear within a minute of the first trades.</p>}
        {rows.map((r, i) => {
          const you = r.username === me;
          return (
            <React.Fragment key={r.username}>
              {i > 0 && r.rank > rows[i - 1].rank + 1 && <div style={{ textAlign: 'center', color: t.mute, fontSize: 12 }}>{'…'}</div>}
              <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '8px 6px', borderTop: `1px solid ${t.rule}`, background: you ? t.pick : 'transparent' }}>
                <span style={{ fontFamily: COND, fontWeight: 600, fontSize: 17, width: 28 }}>{r.rank}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: you ? 600 : 400 }}>
                  {you && <span style={{ display: 'inline-block', width: 8, height: 8, background: t.brand, marginRight: 6 }} />}{you ? 'You' : r.username}
                </span>
                {paid > 0 && r.rank <= paid && <span style={{ fontSize: 11, color: t.mute }}>in the money</span>}
                <span style={{ fontFamily: MONO, color: tone(Number(r.return_pct), t) }}>{pct(r.return_pct)}</span>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </section>
  );
}

function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function Feed({ t, items }) {
  useNow(30000);   // keep the "3m" labels fresh
  return (
    <section>
      <h2 style={h2}>Live</h2>
      <div style={{ marginTop: 8, fontSize: 14 }}>
        {!items.length && <p style={{ margin: 0, padding: '9px 0', borderTop: `1px solid ${t.rule}`, color: t.mute }}>Nothing yet. Trades and new players show up here.</p>}
        {items.map((it, i) => (
          <div key={i} style={{ display: 'flex', gap: 10, padding: '8px 0', borderTop: `1px solid ${t.rule}` }}>
            <span style={{ flex: 1, minWidth: 0, fontWeight: it.is_me ? 600 : 400 }}>
              {it.is_me ? 'You' : it.username}{' '}
              {it.kind === 'join' ? 'joined' : (
                <>{it.side === 'BUY' ? 'bought' : 'sold'} <span style={{ fontFamily: MONO }}>{it.symbol}</span>{' '}
                  <span style={{ fontFamily: MONO, color: t.mute }}>${money(it.notional, 0)}</span></>
              )}
            </span>
            <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}>{ago(it.at)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
