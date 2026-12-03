import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { get, send } from '@/v3/api';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import useBackgroundChecks from '@/v3/useBackgroundChecks';
import {
  listCompetitions, getLeaderboard, getMyEntry, joinCompetition, getPot, getPayouts,
  getCredits, getRace, getQuotes, placeCompetitionOrder, createDuel,
} from '@/services/competitionService';

// Compete (v3 board "V3Compete").

const UP = '▲', DOWN = '▼', DASH = '—', MINUS = '−', EN = '–';
const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };
const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const pct = (v, d = 2) => (v == null ? DASH : `${Number(v) > 0 ? '+' : Number(v) < 0 ? MINUS : ''}${Math.abs(Number(v)).toFixed(d)}%`);
const cr = (v) => (v == null ? DASH : `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 })} credits`);
const usd = (v) => (v == null ? DASH : `$${money(v)}`);
const qtyFmt = (q) => Number(q).toLocaleString('en-US', { maximumFractionDigits: q >= 100 ? 2 : 6 });
const pxFmt = (p) => (p == null ? DASH : money(p, p < 1 ? 4 : 2));
const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const potOf = (c) => Number(c.guaranteed_pot || 0) + Number(c.entry_fee || 0) * Number(c.entrants || 0);
const FORMAT = { CLASSIC: 'League', SPRINT: 'Sprint', DUEL: 'Duel', REPLAY: 'Replay' };

const ghost = (t) => ({ background: 'transparent', color: t.ink, border: `1px solid ${t.ink}`, borderRadius: 4, padding: '9px 14px',
                        font: 'inherit', fontWeight: 600, minHeight: 40, cursor: 'pointer' });
const solid = (t) => ({ background: t.btnBg, color: t.btnFg, border: `1px solid ${t.btnBg}`, borderRadius: 4, padding: '9px 14px',
                        font: 'inherit', fontWeight: 600, minHeight: 40, cursor: 'pointer' });
const sideH = (t) => ({ margin: 0, font: `600 12px ${MONO}`, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.mute,
                        paddingBottom: 8, borderBottom: `1px solid ${t.ink}` });
const linkBtn = (t) => ({ background: 'none', border: 0, padding: 0, font: 'inherit', color: t.ink, textDecoration: 'underline', cursor: 'pointer' });
const field = (t) => ({ border: `1px solid ${t.line}`, borderRadius: 4, padding: 9, font: `16px ${MONO}`, background: t.surface, color: t.ink,
                        minWidth: 0, width: '100%', boxSizing: 'border-box' });

function span(ms) {
  if (ms <= 0) return '0m';
  const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  const s = Math.floor((ms % 6e4) / 1e3);
  return `${m}:${String(s).padStart(2, '0')}`;
}
const dateLabel = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const whenLabel = (iso) => new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

function useNow(ms) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const x = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(x); }, [ms]);
  return now;
}

/** "ends in 18d 4h" / "starts in 12:40" / "finished Oct 7", ticking each second. */
export function When({ c, prefix = true }) {
  const now = useNow(1000);
  const s = +new Date(c.starts_at), e = +new Date(c.ends_at);
  if (c.status === 'CLOSED' || e <= now) return <>{prefix ? 'finished ' : ''}{dateLabel(c.ends_at)}</>;
  if (s > now) return <>{prefix ? 'starts in ' : 'in '}{span(s - now)}</>;
  return <>{prefix ? 'ends in ' : ''}{span(e - now)}{prefix ? '' : ' left'}</>;
}

export const ERR = {
  disqualified: 'You were disqualified from this competition.',
  competition_full: 'This competition is full.',
  not_accepting_entries: 'This competition is no longer taking entries.',
  opponent_not_found: 'No player with that username.',
  bad_opponent: 'Usernames are letters, numbers, dots, dashes and underscores.',
  duel_limit: 'You have reached the daily duel limit. Try again tomorrow.',
  no_bots: 'No practice bot is free right now.',
};
const REASON = {
  'insufficient cash': 'Not enough cash in your competition wallet.',
  'insufficient holdings': 'You do not hold that much.',
  'price feed stale': 'Prices are paused: the price feed is not running.',
  'symbol not in competition': 'That asset is not part of this competition.',
  'outside competition window': 'This competition is not open for trading right now.',
  'order rate limit': 'Too many orders in a minute. Wait a moment.',
  'entry suspended': 'Your entry is suspended.',
};

const rulesFor = (c) => {
  if (c.format === 'REPLAY') return `${c.replay_label || 'A past market'}, at ${Number(c.speed || 3.5).toFixed(1)}x speed`;
  const s = c.allowed_symbols || [];
  if (!s.length) return 'Anything tradable';
  if (s.length <= 3) return `${s.join(' and ')} only`;
  if (s.includes('AAPL')) return 'US stocks only';
  return 'The eight coins';
};

export default function CompetePage() {
  useBackgroundChecks();
  return <V3Frame title="Compete">{({ t, narrow }) => <Compete t={t} phone={narrow} />}</V3Frame>;
}

/** The games still played: sprints and duels (leagues and replays were switched off 2026-10-24). */
const PLAYED = (c) => c.format === 'SPRINT' || c.format === 'DUEL';

/** Which competition the page is about when none is named in the URL. */
function defaultFocus(list) {
  const live = list.filter((c) => c.status !== 'CLOSED' && c.format === 'SPRINT');
  const byEnd = (a, b) => new Date(a.ends_at) - new Date(b.ends_at);
  return (live.filter((c) => c.entered && c.status === 'RUNNING').sort(byEnd)[0]
    || live.filter((c) => c.status === 'RUNNING').sort(byEnd)[0]
    || live[0] || list[0] || null);
}

function Compete({ t, phone }) {
  const { user } = useAuth();
  const me = user?.username;
  const location = useLocation();
  const navigate = useNavigate();
  const [comps, setComps] = useState(null);
  const [err, setErr] = useState(null);
  const [credits, setCredits] = useState(null);
  const [record, setRecord] = useState(null);
  const [note, setNote] = useState(null);           // { ok, text }
  const [duelWith, setDuelWith] = useState(location.state?.duelWith || null);   // prefilled opponent (a profile's Challenge button)
  useEffect(() => {
    if (location.state?.duelWith) setTimeout(() => document.getElementById('rivals')?.scrollIntoView({ behavior: 'smooth' }), 800);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const [stamp, setStamp] = useState(0);            // bumped after a join so the focused entry reloads

  const load = useCallback(async () => {
    const [l, c, r] = await Promise.all([listCompetitions(), getCredits(), get('/api/me/compete-record')]);
    if (l.data) { setComps(l.data); setErr(null); } else setErr(l.error?.error || l.error?.message || 'could not load');
    if (c.data) setCredits(Number(c.data.balance));
    if (r.data) setRecord(r.data);
  }, []);
  useEffect(() => { load(); const x = setInterval(load, 60000); return () => clearInterval(x); }, [load]);

  useEffect(() => { if (!note) return undefined; const x = setTimeout(() => setNote(null), 8000); return () => clearTimeout(x); }, [note]);

  const qid = new URLSearchParams(location.search).get('c');
  const focus = useMemo(() => (comps ? (comps.find((c) => c.id === qid) || defaultFocus(comps)) : null), [comps, qid]);
  const play = (id) => navigate(`/compete/${id}`);
  const pick = (id) => {
    navigate(`/compete?c=${id}`, { replace: true });
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { /* old browsers */ }
  };

  const join = async (c) => {
    if (!me) { navigate('/signup', { state: { from: `/compete?c=${c.id}` } }); return false; }   // guests: account first
    const { data, error } = await joinCompetition(c.id);
    if (error) {
      const text = error.error === 'insufficient_credits'
        ? `Entry costs ${cr(error.entry_fee)} and you have ${cr(error.balance)}.`
        : ERR[error.error] || 'Could not join. Try again.';
      setNote({ ok: false, text }); return false;
    }
    setNote({ ok: true, text: data?.already_entered ? `You were already in ${c.name}.`
      : `You are in ${c.name}. Your competition wallet starts at ${usd(c.starting_balance)}${Number(c.entry_fee) > 0 ? `; entry cost ${cr(c.entry_fee)}` : ''}.` });
    setStamp((s) => s + 1);
    await load();
    return true;
  };

  if (!comps) {
    return <p style={{ padding: '40px 0', color: err ? t.loss : t.mute, fontFamily: SANS }}>
      {err ? `Could not load competitions: ${err}` : 'Loading competitions'}
    </p>;
  }

  const invites = comps.filter((c) => c.format === 'DUEL' && c.invited_me && !c.entered && c.status !== 'CLOSED');

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 0 }}>
      {note && (
        <p role="status" style={{ margin: '12px 0 0', padding: '10px 12px', border: `1px solid ${note.ok ? t.ink : t.loss}`, borderRadius: 4,
                                  color: note.ok ? t.ink : t.loss, fontSize: 14 }}>{note.text}</p>
      )}
      {focus ? (
        <Focus key={focus.id} t={t} phone={phone} c={focus} me={me} stamp={stamp} credits={credits} onJoin={join} onChanged={load}
               side={({ board, mineRow }) => (!me ? (
                 <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                   <h2 style={h2}>Play too</h2>
                   <p style={{ fontSize: 15, lineHeight: 1.5 }}>A free account comes with $100,000 of paper money and 1,000 credits for entry fees. Join any competition, duel a friend, and see where you rank.</p>
                   <Link to="/signup" state={{ from: '/compete' }} style={{ display: 'inline-block', background: t.btnBg, color: t.btnFg, padding: '12px 20px', borderRadius: 4, fontWeight: 600, textDecoration: 'none' }}>Create a free account</Link>
                   <p style={{ fontSize: 14, marginTop: 12 }}>Already have one? <Link to="/signin" state={{ from: '/compete' }} style={{ color: t.ink }}>Sign in</Link></p>
                 </div>
               ) : (
                 <Side t={t} comps={comps} invites={invites} record={record} credits={credits} me={me}
                       board={board} mineRow={mineRow}
                       duelWith={duelWith} setDuelWith={setDuelWith} onJoin={join} onPick={pick} onPlay={play}
                       onDuelMade={(d) => { setNote({ ok: true, text: d.matched ? `Matched with ${d.opponent}${d.bot ? ' (practice bot)' : ''}. Your duel has started.` : `Challenge sent: your duel with ${d.opponent} has started.` }); load().then(() => play(d.id)); }} />
               ))}
               lobby={<Lobby t={t} phone={phone} comps={comps} focusId={focus?.id} onJoin={join} onPick={pick} onPlay={play} />}
               onPlay={play} />
      ) : (
        <p style={{ padding: '40px 0', color: t.mute }}>No competitions yet. A new sprint is added every quarter hour.</p>
      )}
    </div>
  );
}

// ---- the competition in focus -------------------------------------------------------

function useFocusData(c, me, stamp) {
  const [d, setD] = useState({ board: null, entry: null, pot: null, payouts: [], race: [] });
  const refresh = useCallback(async () => {
    const [lb, mine, p, po, rc] = await Promise.all([
      getLeaderboard(c.id), getMyEntry(c.id), getPot(c.id), getPayouts(c.id), getRace(c.id, 5),
    ]);
    setD({ board: lb.data || [], entry: mine.data || null, pot: p.data || null,
           payouts: po.data || [], race: rc.data?.series || [] });
  }, [c.id]);
  // Standings are snapshotted every 60 s on the server; reading faster re-reads the same one.
  useEffect(() => { refresh(); const x = setInterval(refresh, 60000); return () => clearInterval(x); }, [refresh, stamp]);
  const mineRow = d.board?.find((r) => r.username === me) || null;
  return { ...d, mineRow, refresh };
}

function Focus({ t, phone, c, me, stamp, credits, onJoin, onChanged, side, lobby, onPlay }) {
  const { board, entry, pot, payouts, race, mineRow, refresh } = useFocusData(c, me, stamp);
  const now = useNow(30000);
  const running = c.status === 'RUNNING' && new Date(c.ends_at) > now;
  const canTrade = !!entry && running && !entry.entry?.suspended_at;
  const [tab, setTab] = useState(null);
  const view = tab || (board && board.length === 0 && c.format !== 'DUEL' && c.status !== 'CLOSED' ? 'prizes' : 'table');
  const [joining, setJoining] = useState(false);
  const fee = Number(c.entry_fee || 0);
  const paid = pot?.settled ? 0 : (pot?.projected?.length || 0);

  const doJoin = async () => { setJoining(true); const ok = await onJoin(c); setJoining(false); if (ok) onPlay(c.id); else refresh(); };
  const joinLabel = joining ? 'Joining' : c.format === 'DUEL' && c.invited_me ? 'Accept challenge' : fee > 0 ? `Join for ${cr(fee)}` : 'Join, free';

  const tabs = [['table', 'Standings'], ['race', 'Race'], ['prizes', 'Prizes']];
  if (entry) tabs.push(['trade', 'Trade']);

  return (
    <>
      {/* hero: the event first (name, pool, players, clock), your status beside it */}
      <section style={{ display: 'flex', gap: phone ? 22 : 48, padding: phone ? '18px 0 22px' : '34px 0 30px', flexWrap: 'wrap',
                        borderBottom: `1px solid ${t.line}`, alignItems: 'stretch' }}>
        <div style={{ flex: '999 1 520px', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', font: `500 12px ${MONO}`, letterSpacing: '0.08em',
                        textTransform: 'uppercase', color: t.mute }}>
            <span>{c.series === 'season-monthly' ? 'Monthly league' : FORMAT[c.format] || 'Competition'}</span>
            <span aria-hidden="true">·</span>
            <span>{rulesFor(c)}</span>
            {running && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: t.ink }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: t.ink }} />Live</span>}
          </div>
          <h1 style={{ margin: '10px 0 0', fontFamily: COND, fontWeight: 700, fontSize: phone ? 34 : 56, lineHeight: 1.02, letterSpacing: '-0.01em' }}>{c.name}</h1>
          {c.description && <p style={{ margin: '10px 0 0', fontSize: phone ? 14 : 15, color: t.mute, maxWidth: 620, lineHeight: 1.5 }}>{c.description}</p>}
          <dl style={{ display: 'grid', gridTemplateColumns: phone ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, auto))', justifyContent: 'start',
                       gap: phone ? '14px 18px' : '0', margin: phone ? '20px 0 0' : '26px 0 0' }}>
            {[
              [c.format === 'DUEL' ? 'Prize' : pot?.settled ? 'Paid out' : 'Prize pool',
               c.format === 'DUEL' ? 'Bragging rights' : `${Number(pot?.pot ?? potOf(c)).toLocaleString('en-US', { maximumFractionDigits: 0 })} cr`],
              ['Traders', String(board?.length || c.entrants || 0)],
              ['Each starts with', usd(c.starting_balance)],
              [c.status === 'CLOSED' || new Date(c.ends_at) <= now ? 'Ended' : new Date(c.starts_at) > now ? 'Starts in' : 'Ends in', <Countdown key="cd" c={c} />],
            ].map(([k, v], i) => (
              <div key={k} style={{ padding: phone ? 0 : i ? '0 28px' : '0 28px 0 0', borderLeft: !phone && i ? `1px solid ${t.line}` : 0 }}>
                <dt style={{ fontSize: 12, color: t.mute }}>{k}</dt>
                <dd style={{ margin: '4px 0 0', fontFamily: COND, fontWeight: 600, fontSize: phone ? 22 : 28, lineHeight: 1.1, whiteSpace: 'nowrap',
                             fontVariantNumeric: 'tabular-nums' }}>{v}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* your status */}
        <aside aria-label="Your status" style={{ flex: '1 1 280px', minWidth: 0, maxWidth: phone ? 'none' : 360, display: 'flex', flexDirection: 'column',
                                                justifyContent: 'flex-end', gap: 10, paddingLeft: phone ? 0 : 32, borderLeft: phone ? 0 : `1px solid ${t.line}` }}>
          {mineRow ? (
            <>
              <div style={{ fontSize: 12, color: t.mute }}>Your place</div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                <span style={{ fontFamily: COND, fontWeight: 700, fontSize: phone ? 48 : 64, lineHeight: 0.9 }}>#{mineRow.rank}</span>
                <span style={{ fontFamily: COND, fontSize: 20, color: t.mute }}>of {board.length}</span>
                <span style={{ marginLeft: 'auto', fontFamily: MONO, fontSize: 15, color: tone(Number(mineRow.return_pct), t) }}>{pct(mineRow.return_pct)}</span>
              </div>
              {Number(mineRow.rank_change) !== 0 && mineRow.rank_change != null && (
                <div style={{ fontFamily: MONO, fontSize: 13, color: t.mute }}>
                  {mineRow.rank_change > 0 ? UP : DOWN} {Math.abs(mineRow.rank_change)} place{Math.abs(mineRow.rank_change) === 1 ? '' : 's'} in the last hour
                </div>
              )}
              <p style={{ margin: 0, fontSize: 14, lineHeight: 1.45 }}>{gapLine(board, mineRow)}</p>
            </>
          ) : entry ? (
            <>
              <div style={{ fontFamily: COND, fontWeight: 600, fontSize: 26 }}>You're in</div>
              <p style={{ margin: 0, fontSize: 14, color: t.mute }}>Your place appears at the next snapshot, within a minute of your first trade.</p>
            </>
          ) : c.status === 'CLOSED' ? (
            <>
              <div style={{ fontFamily: COND, fontWeight: 600, fontSize: 26 }}>Finished</div>
              <p style={{ margin: 0, fontSize: 14, color: t.mute }}>{board?.length || c.entrants || 0} traders took part. Final standings below.</p>
            </>
          ) : (
            <>
              <p style={{ margin: 0, fontSize: 14, lineHeight: 1.45, color: t.mute }}>
                {c.format === 'DUEL' && c.invited_me ? `${c.created_by_name} challenged you. You both get ${usd(c.starting_balance)} and the same prices.`
                  : `Trade a separate ${usd(c.starting_balance)} wallet. Your main portfolio is not touched.`}
              </p>
              <button type="button" onClick={doJoin} disabled={joining}
                      style={{ ...solid(t), minHeight: 48, padding: '12px 20px', fontSize: 16, width: '100%', opacity: joining ? 0.6 : 1 }}>{joinLabel}</button>
              {fee > 0 && credits != null && <span style={{ fontSize: 13, color: t.mute }}>You have {cr(credits)}</span>}
            </>
          )}
          {entry && c.status !== 'CLOSED' && (
            <button type="button" onClick={() => onPlay(c.id)} style={{ ...solid(t), minHeight: 48, padding: '12px 20px', fontSize: 16, width: '100%' }}>
              {c.status === 'OPEN' ? 'Open your game' : 'Trade now'}
            </button>
          )}
        </aside>
      </section>

      {c.format === 'REPLAY' && <ReplayClock t={t} c={c} />}
      {entry?.entry?.suspended_at && (
        <p role="alert" style={{ margin: '14px 0 0', padding: '10px 12px', border: `1px solid ${t.loss}`, borderRadius: 4, fontSize: 14 }}>
          <strong>Your entry is suspended.</strong> {entry.entry.suspended_reason || 'Contact support for details.'} You can still see
          the standings, but new orders are refused.
        </p>
      )}

      <div style={{ display: 'flex', gap: 56, padding: '32px 0 8px', flexWrap: 'wrap' }}>
        <section style={{ flex: '999 1 620px', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 18, flexWrap: 'wrap' }}>
            <h2 style={h2}>{c.series === 'season-monthly' ? 'Season' : FORMAT[c.format] || 'Competition'}</h2>
            <div role="tablist" aria-label="Competition view" style={{ display: 'flex', gap: 16, fontSize: 14 }}>
              {tabs.map(([k, label]) => (
                <button key={k} role="tab" aria-selected={view === k} onClick={() => setTab(k)}
                        style={{ background: 'none', border: 0, borderBottom: `2px solid ${view === k ? t.ink : 'transparent'}`, padding: '4px 0', font: 'inherit',
                                 fontWeight: view === k ? 600 : 400, color: view === k ? t.ink : t.mute, minHeight: 34, cursor: 'pointer' }}>{label}</button>
              ))}
            </div>
            {c.format !== 'DUEL' && paid > 0 && (
              <span style={{ marginLeft: phone ? 0 : 'auto', fontSize: 13, color: t.mute }}>top {paid} paid</span>
            )}
          </div>
          {view === 'table' && <Standings t={t} phone={phone} board={board} me={me} pot={pot} paid={paid} start={c.starting_balance} />}
          {view === 'race' && <Race t={t} series={race} />}
          {view === 'prizes' && <Prizes t={t} c={c} pot={pot} payouts={payouts} credits={credits} />}
          {view === 'trade' && entry && (
            canTrade ? <Ticket t={t} phone={phone} c={c} entry={entry} rank={mineRow?.rank}
                               onTraded={() => { refresh(); onChanged(); }} />
              : <p style={{ marginTop: 14, color: t.mute }}>{running ? 'Trading is paused for your entry.' : c.status === 'OPEN'
                  ? <>Trading opens when it starts, in <When c={c} prefix={false} />.</> : 'This competition has finished; the final standings are on the Standings tab.'}</p>
          )}
          {lobby}
        </section>
        {side({ board, mineRow })}
      </div>
    </>
  );
}

function gapLine(board, mine) {
  if (board.length === 1) return 'Only you so far. Invite someone, or wait for the next snapshot.';
  if (mine.rank === 1) {
    const second = board.find((r) => r.rank === 2);
    return `Leading by ${(Number(mine.return_pct) - Number(second.return_pct)).toFixed(2)} pts over ${second.username}.`;
  }
  const ahead = board.find((r) => r.rank === mine.rank - 1);
  return `${(Number(ahead.return_pct) - Number(mine.return_pct)).toFixed(2)} pts behind ${ahead.username} for #${ahead.rank}.`;
}

/** The replay clock, in the browser for display; prices come from the server's clock. */
export function ReplayClock({ t, c }) {
  const now = useNow(1000);
  const s = +new Date(c.starts_at), e = +new Date(c.ends_at), a = +new Date(c.replay_from), b = +new Date(c.replay_to);
  const f = Math.min(1, Math.max(0, (now - s) / (e - s)));
  const clock = new Date(a + f * (b - a));
  return (
    <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap', padding: '12px 0', borderBottom: `1px solid ${t.line}`, fontSize: 14 }}>
      <span>Market time <span style={{ fontFamily: MONO, fontWeight: 500 }}>
        {clock.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })} UTC</span></span>
      <span style={{ color: t.mute }}>{((b - a) / (e - s)).toFixed(1)}x speed, future hidden</span>
      <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 120, height: 4, background: t.line, display: 'block' }}><span style={{ display: 'block', height: 4, width: `${f * 100}%`, background: t.ink }} /></span>
        <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}>{Math.round(f * 100)}%</span>
      </span>
    </div>
  );
}

// ---- standings, race, prizes ------------------------------------------------------

function Standings({ t, phone, board, me, pot, paid, start }) {
  const [all, setAll] = useState(false);
  if (board == null) return <p style={{ marginTop: 14, color: t.mute }}>Loading standings</p>;
  if (!board.length) return <p style={{ marginTop: 14, color: t.mute }}>No standings yet. Places are published every minute once trading starts.</p>;
  const prize = new Map((pot?.settled ? [] : pot?.projected || []).map((p) => [p.place, p.amount]));
  const LIMIT = 25;
  const mine = board.find((r) => r.username === me);
  let rows = all ? board : board.slice(0, LIMIT);
  if (!all && mine && mine.rank > LIMIT) rows = [...rows, mine];
  const th = (label, left, hide) => (hide ? null : (
    <th style={{ fontWeight: 500, fontSize: 12, color: t.mute, padding: left ? '10px 12px 10px 0' : '10px 12px', borderBottom: `1px solid ${t.ink}`,
                 textAlign: left ? 'left' : 'right', whiteSpace: 'nowrap' }}>{label}</th>));
  const td = { padding: '10px 12px', borderBottom: `1px solid ${t.rule}`, fontFamily: MONO, textAlign: 'right', whiteSpace: 'nowrap' };
  const cols = phone ? 4 : 7;
  return (
    <>
      {board.length >= 3 && <Podium t={t} board={board} me={me} phone={phone} />}
      <div style={{ overflowX: 'auto', marginTop: 8 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead><tr>
            {th('Rank', true)}{th('Trader', true)}{th('Return')}{th('Worst drop', false, phone)}{th('Trades', false, phone)}{th('Last hour')}{th('Prize', false, phone)}
          </tr></thead>
          <tbody>
            {rows.map((r, idx) => {
              const you = r.username === me;
              const move = Number(r.rank_change || 0);
              const bubble = paid > 0 && r.rank === paid + 1;
              const gapRow = idx > 0 && r.rank > rows[idx - 1].rank + 1;
              return (
                <React.Fragment key={r.username}>
                  {(bubble || gapRow) && (
                    <tr><td colSpan={cols} style={{ padding: '4px 0' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: t.mute }}>
                        <span style={{ flex: 1, borderTop: `1px dashed ${t.mute}` }} />{bubble ? 'prize cut-off' : '…'}<span style={{ flex: 1, borderTop: `1px dashed ${t.mute}` }} />
                      </div>
                    </td></tr>
                  )}
                  <tr style={{ background: you ? t.pick : 'transparent' }}>
                    <td style={{ ...td, textAlign: 'left', padding: '10px 12px 10px 8px', fontFamily: COND, fontWeight: 600, fontSize: 20, width: 56 }}>{r.rank}</td>
                    <td style={{ ...td, textAlign: 'left', fontFamily: SANS, padding: '10px 12px 10px 0', fontWeight: you ? 600 : 400, whiteSpace: 'normal' }}>
                      <span style={{ display: 'inline-block', width: 8, height: 8, background: you ? t.brand : 'transparent', marginRight: 8 }} />
                      {you ? 'You' : r.username}
                    </td>
                    <td style={{ ...td, color: tone(Number(r.return_pct), t) }}>{pct(r.return_pct)}</td>
                    {!phone && <td style={td}>{r.max_drawdown == null ? DASH : `${Math.abs(Number(r.max_drawdown)).toFixed(1)}%`}</td>}
                    {!phone && <td style={td}>{r.trade_count}</td>}
                    <td style={{ ...td, color: tone(move, t) }}>{move ? `${move > 0 ? UP : DOWN} ${Math.abs(move)}` : EN}</td>
                    {!phone && <td style={{ ...td, color: prize.get(r.rank) ? t.ink : t.mute }}>{prize.get(r.rank) ? Number(prize.get(r.rank)).toLocaleString('en-US', { maximumFractionDigits: 0 }) : EN}</td>}
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 16, alignItems: 'baseline', marginTop: 10, fontSize: 13, color: t.mute, flexWrap: 'wrap' }}>
        {board.length > LIMIT && <button type="button" onClick={() => setAll(!all)} style={{ ...linkBtn(t), color: t.mute }}>{all ? 'Top 25' : `All ${board.length}`}</button>}
        <span>Updated every minute. Return is against the {usd(start)} start; worst drop is the largest fall from a peak. Prizes are in credits.</span>
      </div>
    </>
  );
}

/** Each leader's return over time, plus yours, from the minute snapshots. */
function Race({ t, series }) {
  if (!series?.length || !series.some((s) => s.points.length > 1)) {
    return <p style={{ marginTop: 14, color: t.mute }}>The race fills in as the minute snapshots arrive.</p>;
  }
  const W = 700, H = 260, pts = series.flatMap((s) => s.points);
  const t0 = Math.min(...pts.map((p) => p.t)), t1 = Math.max(...pts.map((p) => p.t));
  const r0 = Math.min(0, ...pts.map((p) => p.r)), r1 = Math.max(0, ...pts.map((p) => p.r));
  const x = (v) => ((v - t0) / (t1 - t0 || 1)) * W;
  const y = (v) => 16 + (1 - (v - r0) / (r1 - r0 || 1)) * (H - 32);
  const strokes = [[t.ink, 2, ''], [t.soft, 2, ''], [t.mute, 2, '6 3'], [t.mute, 1.5, '2 3'], [t.soft, 1.5, '6 3']];
  let k = 0;
  const label = series.map((s) => `${s.isMe ? 'you' : s.username} ${pct(s.points.at(-1)?.r)}`).join(', ');
  return (
    <svg viewBox={`0 0 ${W + 70} ${H + 24}`} role="img" aria-label={`Race, return over time: ${label}`} style={{ width: '100%', height: 300, marginTop: 12 }}>
      <line x1="0" y1={y(0)} x2={W} y2={y(0)} stroke={t.mute} strokeDasharray="2 4" />
      {series.map((s) => {
        const [col, w, dash] = s.isMe ? [t.brand, 3, ''] : strokes[k++ % strokes.length];
        const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.r).toFixed(1)}`).join(' ');
        const last = s.points.at(-1);
        return (
          <g key={s.username}>
            <path d={d} fill="none" stroke={col} strokeWidth={w} strokeDasharray={dash} />
            <text x={x(last.t) + 8} y={y(last.r) + 4} fontSize="13" fontWeight={s.isMe ? 600 : 400} fill={t.ink} fontFamily={SANS}>{s.isMe ? 'You' : `#${s.rank}`}</text>
          </g>
        );
      })}
      <text x="0" y={H + 20} fontSize="12" fill={t.mute} fontFamily={SANS}>{dateLabel(t0)}</text>
      <text x={W} y={H + 20} fontSize="12" fill={t.mute} textAnchor="end" fontFamily={SANS}>Now</text>
    </svg>
  );
}

function Prizes({ t, c, pot, payouts, credits }) {
  if (c.format === 'DUEL') return <p style={{ marginTop: 14, color: t.mute }}>Duels are for bragging rights: no fee, no prize.</p>;
  if (!pot) return <p style={{ marginTop: 14, color: t.mute }}>Loading prizes</p>;
  const line = { display: 'flex', padding: '10px 0', borderTop: `1px solid ${t.rule}` };
  const CAT = { RANK: (p) => `${ordinal(p.rank)} place`, RISK: () => 'Best risk-adjusted return', ROOKIE: () => 'Top newcomer' };
  return (
    <div style={{ fontSize: 14, marginTop: 10 }}>
      {payouts.length > 0 ? payouts.map((p, i) => (
        <div key={i} style={line}><span style={{ flex: 1 }}>{CAT[p.category]?.(p) || p.category}, {p.username}</span><span style={{ fontFamily: MONO }}>{cr(p.amount)}</span></div>
      )) : (pot.projected || []).map((p) => (
        <div key={p.place} style={line}><span style={{ flex: 1 }}>{ordinal(p.place)}</span><span style={{ fontFamily: MONO }}>{cr(p.amount)}</span></div>
      ))}
      {!payouts.length && !(pot.projected || []).length && <p style={{ color: t.mute }}>Places are paid once people have joined.</p>}
      <p style={{ margin: '10px 0 0', fontSize: 13, color: t.mute }}>
        {pot.settled ? 'Final pool' : 'Pool'} {cr(pot.pot)}: {cr(pot.guaranteed_pot)} guaranteed
        {Number(pot.entry_fee) > 0 && <> plus {cr(pot.entry_fee)} for each of {pot.entrants} entries</>}.
        {pot.shares && <> {Math.round(pot.shares.rank * 100)}% goes to places, {Math.round(pot.shares.risk * 100)}% to the best risk-adjusted return and {Math.round(pot.shares.rookie * 100)}% to the top newcomer.</>}
        {' '}Credits are in-app only, never real money. Paid automatically when it closes.
        {credits != null && <> You have {cr(credits)}.</>}
      </p>
    </div>
  );
}

// ---- trading inside the competition ------------------------------------------------
// The ticket never names a price: it sends symbol, side and quantity, and the
// server fills at the competition's own price (live, or the replay clock's).

export function Ticket({ t, phone, c, entry, rank, onTraded, onSym }) {
  const replay = c.format === 'REPLAY';
  const [quotes, setQuotes] = useState(null);
  const [sym, setSym] = useState(null);
  const [side, setSide] = useState('buy');
  const [amount, setAmount] = useState('1000');
  const [sellQty, setSellQty] = useState(null);   // exact quantity when "Sell all" is used
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const { data } = await getQuotes(c.id);
      if (!alive || !data) return;
      setQuotes(data.quotes || []);
      setSym((s) => s ?? data.quotes?.[0]?.symbol ?? null);
    };
    load();
    const x = setInterval(load, replay ? 15000 : 30000);   // a replay clock runs 3.5x faster
    return () => { alive = false; clearInterval(x); };
  }, [c.id, replay]);
  useEffect(() => { setReview(false); }, [sym, side, amount]);
  useEffect(() => { if (sym) onSym?.(sym, quotes?.find((x) => x.symbol === sym)); }, [sym, quotes, onSym]);
  useEffect(() => { setSellQty(null); setMsg(null); }, [sym, side]);

  const q = quotes?.find((x) => x.symbol === sym);
  const cash = Number(entry.entry?.cash || 0);
  const holdings = entry.holdings || [];
  const held = Number(holdings.find((h) => h.symbol === sym)?.quantity || 0);
  const value = cash + holdings.reduce((s, h) => s + Number(h.quantity) * Number(h.last_price || 0), 0);
  const start = Number(c.starting_balance);
  const usdAmt = Number(String(amount).replace(/,/g, ''));
  const qty = sellQty ?? (q && usdAmt > 0 ? usdAmt / q.price : 0);
  const problem = !q ? 'Pick an asset.'
    : !(qty > 0) ? 'Enter an amount.'
      : side === 'buy' && usdAmt > cash + 1e-9 ? `Not enough cash: you have ${usd(cash)}.`
        : side === 'sell' && qty > held + 1e-9 ? (held > 0 ? `You hold ${qtyFmt(held)} ${sym}.` : `You hold no ${sym}.`) : null;

  const place = async () => {
    setBusy(true); setMsg(null);
    const { data, error } = await placeCompetitionOrder(c.id, { symbol: sym, side: side.toUpperCase(), quantity: Number(qty.toFixed(8)) });
    setBusy(false); setReview(false);
    if (error) { setMsg({ ok: false, text: REASON[error.reason] || error.reason || error.error || 'The server refused the order.' }); return; }
    setMsg({ ok: true, text: `${side === 'buy' ? 'Bought' : 'Sold'} ${qtyFmt(data.quantity)} ${sym} at $${pxFmt(Number(data.fillPrice))}.` });
    setAmount(''); setSellQty(null);
    onTraded();
  };

  const sideBtn = (k, label) => (
    <button type="button" onClick={() => setSide(k)} aria-pressed={side === k}
            style={{ background: side === k ? t.btnBg : 'transparent', color: side === k ? t.btnFg : t.ink, border: 0, padding: 10,
                     font: 'inherit', fontWeight: 600, minHeight: 44, cursor: 'pointer' }}>{label}</button>
  );
  const row = (k, v, color) => (
    <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: t.mute }}>{k}</span><span style={{ color }}>{v}</span></div>
  );

  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ display: 'flex', gap: phone ? 16 : 28, flexWrap: 'wrap', fontSize: 14, padding: '4px 0 14px' }}>
        <span style={{ color: t.mute }}>Value <span style={{ fontFamily: MONO, color: t.ink }}>{usd(value)}</span></span>
        <span style={{ color: t.mute }}>Cash <span style={{ fontFamily: MONO, color: t.ink }}>{usd(cash)}</span></span>
        <span style={{ color: t.mute }}>Return <span style={{ fontFamily: MONO, color: tone(value - start, t) }}>{pct(((value - start) / start) * 100)}</span></span>
        {rank && <span style={{ color: t.mute }}>Rank <span style={{ fontFamily: MONO, color: t.ink }}>#{rank}</span></span>}
      </div>
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div role="listbox" aria-label="Assets in this competition" style={{ flex: '1 1 260px', minWidth: 0, fontSize: 14 }}>
          {quotes == null && <p style={{ color: t.mute }}>Loading prices</p>}
          {quotes?.map((x) => {
            const on = x.symbol === sym;
            const h = holdings.find((y) => y.symbol === x.symbol);
            return (
              <button key={x.symbol} type="button" role="option" aria-selected={on} onClick={() => setSym(x.symbol)}
                      style={{ display: 'flex', width: '100%', alignItems: 'baseline', gap: 10, padding: '9px 8px', border: 0, borderTop: `1px solid ${t.rule}`,
                               background: on ? t.chip : 'transparent', color: t.ink, font: 'inherit', textAlign: 'left', cursor: 'pointer', minHeight: 40 }}>
                <span style={{ fontWeight: 600, width: 56 }}>{x.symbol}</span>
                <span style={{ flex: 1, fontSize: 12, color: t.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h ? `you hold ${qtyFmt(Number(h.quantity))}` : x.name}</span>
                <span style={{ fontFamily: MONO }}>{pxFmt(Number(x.price))}</span>
                <span style={{ fontFamily: MONO, fontSize: 12, width: 64, textAlign: 'right', color: tone(Number(x.change_pct), t) }}>{x.change_pct == null ? DASH : pct(x.change_pct)}</span>
              </button>
            );
          })}
          {replay && <p style={{ fontSize: 12, color: t.mute, margin: '8px 0 0' }}>Change is since the replay began. Prices update as the replay clock moves.</p>}
        </div>
        <section aria-label="Order" style={{ flex: '1 1 280px', minWidth: 0, background: t.surface, border: `1px solid ${t.line}`, borderRadius: 6, padding: 16,
                                             display: 'flex', flexDirection: 'column', gap: 14, boxSizing: 'border-box' }}>
          <div role="group" aria-label="Side" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', border: `1px solid ${t.ink}`, borderRadius: 4, overflow: 'hidden' }}>
            {sideBtn('buy', `Buy ${sym || ''}`)}{sideBtn('sell', `Sell ${sym || ''}`)}
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: t.mute }}>
            <span style={{ display: 'flex' }}>Amount (USD)
              {side === 'sell' && held > 0 && (
                <button type="button" onClick={() => { setSellQty(held); setAmount(q ? (held * q.price).toFixed(2) : ''); }}
                        style={{ ...linkBtn(t), marginLeft: 'auto', fontSize: 12 }}>Sell all {qtyFmt(held)}</button>
              )}
            </span>
            <input value={amount} onChange={(e) => { setSellQty(null); setAmount(e.target.value); }} placeholder="0.00" inputMode="decimal" style={field(t)} />
          </label>
          <div style={{ fontFamily: MONO, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {row(replay ? 'Price (replay clock)' : 'Price (live)', q ? pxFmt(Number(q.price)) : DASH)}
            {row('Quantity', qty > 0 ? `${qtyFmt(qty)} ${sym}` : DASH)}
            {row('Cash after', q && qty > 0 ? usd(side === 'buy' ? cash - qty * q.price : cash + qty * q.price) : usd(cash))}
          </div>
          {review && !problem ? (
            <div style={{ border: `1px solid ${t.ink}`, borderRadius: 4, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 14 }}>{side === 'buy' ? 'Buy' : 'Sell'} <strong>{qtyFmt(qty)} {sym}</strong> at the competition price, about <strong>{usd(qty * q.price)}</strong>. The server sets the final price.</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={place} disabled={busy} style={{ ...solid(t), flex: 1, minHeight: 46, opacity: busy ? 0.6 : 1 }}>{busy ? 'Placing' : `Confirm ${side}`}</button>
                <button type="button" onClick={() => setReview(false)} style={{ ...ghost(t), borderColor: t.line, fontWeight: 400, minHeight: 46 }}>Edit</button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => { setMsg(null); if (problem) setMsg({ ok: false, text: problem }); else setReview(true); }}
                    style={{ ...solid(t), minHeight: 46 }}>{side === 'buy' ? 'Review buy' : 'Review sell'}</button>
          )}
          {msg && <p role="status" style={{ margin: 0, fontSize: 13, color: msg.ok ? t.ink : t.loss }}>{msg.text}</p>}
          <p style={{ margin: 0, fontSize: 12, color: t.mute }}>This wallet belongs to {c.name} only. Your main portfolio is not touched.</p>
        </section>
      </div>
    </div>
  );
}

// ---- the lobby: every competition in one list, joinable from its row ---------------

/** D HH:MM:SS to the start (if not started) or the end, ticking each second. */
function Countdown({ c }) {
  const now = useNow(1000);
  const s = +new Date(c.starts_at), e = +new Date(c.ends_at);
  if (c.status === 'CLOSED' || e <= now) return <>{dateLabel(c.ends_at)}</>;
  const ms = Math.max(0, (s > now ? s : e) - now);
  const d = Math.floor(ms / 864e5);
  const p = (x) => String(x).padStart(2, '0');
  return <>{d ? `${d}d ` : ''}{p(Math.floor((ms % 864e5) / 36e5))}:{p(Math.floor((ms % 36e5) / 6e4))}:{p(Math.floor((ms % 6e4) / 1e3))}</>;
}

/** Top three as a podium, above the standings. */
function Podium({ t, board, me, phone }) {
  const [w, s2, s3] = board;
  const pod = [[s2, 2, 52], [w, 1, 76], [s3, 3, 38]].filter(([r]) => r);
  return (
    <div role="img" aria-label={`Top three: ${pod.map(([r, p]) => `${ordinal(p)} ${r.username === me ? 'you' : r.username} ${pct(r.return_pct, 1)}`).join(', ')}`}
         style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: 8, padding: '18px 0 4px' }}>
      {pod.map(([r, place, h]) => {
        const you = r.username === me;
        return (
          <div key={place} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: phone ? 100 : 150 }}>
            <span style={{ fontSize: 14, fontWeight: place === 1 || you ? 600 : 400, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {you ? 'You' : r.username}</span>
            <span style={{ fontFamily: MONO, fontSize: 13, color: tone(Number(r.return_pct), t) }}>{pct(r.return_pct, 1)}</span>
            <div style={{ width: '100%', height: h, background: you ? t.brand : place === 1 ? t.ink : t.chip, color: you || place === 1 ? t.bg : t.ink,
                          border: place === 1 || you ? 0 : `1px solid ${t.line}`, borderBottom: 0, display: 'flex', justifyContent: 'center',
                          paddingTop: 8, boxSizing: 'border-box', font: `700 ${place === 1 ? 24 : 20}px ${COND}` }}>{place}</div>
          </div>
        );
      })}
    </div>
  );
}

// Only two kinds of game are played now (the operator, 2026-10-24): 15-minute sprints and duels.
const LOBBY_FILTERS = [['open', 'Coming up'], ['mine', 'Yours'], ['done', 'Finished']];

function Lobby({ t, phone, comps, focusId, onJoin, onPick, onPlay }) {
  const [f, setF] = useState('open');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(null);
  const now = Date.now();
  const live = (c) => c.status === 'RUNNING' && new Date(c.ends_at) > now;
  const rows = comps.filter((c) => {
    if (!PLAYED(c)) return false;
    if (c.format === 'DUEL' && !c.entered) return false;
    if (f === 'done') return c.status === 'CLOSED' && (c.entrants > 0 || c.entered);
    if (c.status === 'CLOSED' || new Date(c.ends_at) <= now) return false;
    if (f === 'mine') return c.entered;
    return true;
  }).sort((a, b) => (f === 'done' ? new Date(b.ends_at) - new Date(a.ends_at)
    : (live(b) - live(a)) || (live(a) ? new Date(a.ends_at) - new Date(b.ends_at) : new Date(a.starts_at) - new Date(b.starts_at))));
  const shown = more ? rows : rows.slice(0, 10);
  const th = (label, left, hide) => (hide ? null : (
    <th style={{ fontWeight: 500, fontSize: 12, color: t.mute, padding: '10px 14px 10px 0', borderBottom: `1px solid ${t.ink}`, textAlign: left ? 'left' : 'right',
                 whiteSpace: 'nowrap' }}>{label}</th>));
  const td = { padding: '14px 14px 14px 0', borderBottom: `1px solid ${t.rule}`, textAlign: 'right', fontFamily: MONO, whiteSpace: 'nowrap', verticalAlign: 'middle' };
  const act = async (c) => {
    if (c.entered) { onPlay(c.id); return; }
    if (c.status === 'CLOSED') { onPick(c.id); return; }
    setBusy(c.id);
    if (await onJoin(c)) onPlay(c.id);
    setBusy(null);
  };
  return (
    <section style={{ padding: '36px 0 8px' }} aria-label="Competitions">
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 18, flexWrap: 'wrap' }}>
        <h2 style={h2}>Competitions</h2>
        <span style={{ fontSize: 13, color: t.mute }}>A new 15-minute sprint every quarter hour. Duels are on the right.</span>
      </div>
      <div role="group" aria-label="Filter competitions" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 14 }}>
        {LOBBY_FILTERS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={f === k} onClick={() => { setF(k); setMore(false); }}
                  style={{ background: f === k ? t.btnBg : 'transparent', color: f === k ? t.btnFg : t.ink, border: `1px solid ${f === k ? t.btnBg : t.line}`,
                           borderRadius: 999, padding: '5px 14px', font: `500 13px ${SANS}`, minHeight: 32, cursor: 'pointer' }}>{label}</button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p style={{ color: t.mute, marginTop: 16 }}>{f === 'mine' ? 'You have not entered any yet.' : 'None right now. The next sprint is added within a minute.'}</p>
      ) : (
        <div style={{ overflowX: 'auto', marginTop: 10 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead><tr>
              {th('Competition', true)}{th(f === 'done' ? 'Ended' : 'Starts / ends', false)}{th('Entry', false, phone)}
              {th('Pool', false, phone)}{th('Traders', false, phone)}<th style={{ borderBottom: `1px solid ${t.ink}` }} />
            </tr></thead>
            <tbody>
              {shown.map((c) => {
                const fee = Number(c.entry_fee || 0);
                const isLive = live(c);
                return (
                  <tr key={c.id} style={{ background: c.id === focusId ? t.chip : 'transparent' }}>
                    <td style={{ ...td, textAlign: 'left', fontFamily: SANS, whiteSpace: 'normal', minWidth: phone ? 150 : 260 }}>
                      <button type="button" onClick={() => onPick(c.id)} style={{ ...linkBtn(t), textDecoration: 'none', textAlign: 'left', fontWeight: 600, fontSize: 15 }}>
                        {c.format === 'DUEL' ? `Duel: ${c.created_by_name} vs ${c.invited_name}` : c.name}
                      </button>
                      {c.entered && <span style={{ marginLeft: 8, font: `600 11px ${MONO}`, color: t.ink, background: t.pick, padding: '1px 6px', borderRadius: 3 }}>YOU'RE IN</span>}
                      <div style={{ fontSize: 13, color: t.mute, marginTop: 2 }}>{rulesFor(c)} · {usd(c.starting_balance)} each</div>
                    </td>
                    <td style={td}>
                      <div style={{ fontSize: 11, color: isLive ? t.ink : t.mute, fontFamily: SANS, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        {c.status === 'CLOSED' ? 'ended' : isLive ? 'live · ends in' : new Date(c.starts_at) - now < 864e5 ? 'starts in' : 'starts'}</div>
                      {c.status !== 'CLOSED' && !isLive && new Date(c.starts_at) - now >= 864e5 ? whenLabel(c.starts_at) : <Countdown c={c} />}
                    </td>
                    {!phone && <td style={td}>{c.format === 'DUEL' ? EN : fee > 0 ? `${fee} cr` : 'Free'}</td>}
                    {!phone && <td style={td}>{c.format === 'DUEL' ? EN : `${potOf(c).toLocaleString('en-US')} cr`}</td>}
                    {!phone && <td style={td}>{c.entrants}</td>}
                    <td style={{ ...td, paddingRight: 0, width: 1 }}>
                      <button type="button" disabled={busy === c.id} onClick={() => act(c)}
                              style={{ ...ghost(t), border: `1px solid ${c.entered ? t.ink : t.line}`, minHeight: 36, minWidth: 76, padding: '6px 14px',
                                       whiteSpace: 'nowrap', opacity: busy === c.id ? 0.6 : 1 }}>
                        {busy === c.id ? 'Joining' : c.status === 'CLOSED' ? 'Results' : c.entered ? 'Play' : 'Join'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length > 10 && <button type="button" onClick={() => setMore(!more)} style={{ ...linkBtn(t), color: t.mute, fontSize: 13, marginTop: 10 }}>{more ? 'Fewer' : `All ${rows.length}`}</button>}
        </div>
      )}
    </section>
  );
}

// ---- side column: invites, rivals and duels, movers, your record --------------------

const DUEL_LENGTHS = [[0.25, '15 min'], [1, '1 hour'], [24, '1 day'], [72, '3 days']];

function Side({ t, comps, invites, record, credits, me, board, mineRow, duelWith, setDuelWith, onJoin, onPick, onPlay, onDuelMade }) {
  // Head-to-head per opponent from finished duels.
  const h2h = new Map();
  for (const d of record?.duels || []) {
    if (d.status !== 'CLOSED' || !d.opponent || d.final_rank == null) continue;
    const r = h2h.get(d.opponent) || { w: 0, l: 0 };
    if (d.final_rank === 1) r.w++; else r.l++;
    h2h.set(d.opponent, r);
  }
  const rivals = [];
  if (board && mineRow) {
    const ahead = board.find((r) => r.rank === mineRow.rank - 1);
    const behind = board.find((r) => r.rank === mineRow.rank + 1);
    if (ahead) rivals.push({ name: ahead.username, why: `#${ahead.rank}, just ahead of you`, act: 'Duel' });
    if (behind) rivals.push({ name: behind.username, why: `#${behind.rank}, right behind you`, act: 'Duel' });
  }
  for (const [name, r] of h2h) {
    if (rivals.length >= 4 || rivals.some((x) => x.name === name)) continue;
    rivals.push({ name, why: `You're ${r.w}${EN}${r.l} against them`, act: 'Rematch' });
  }
  const movers = (board || []).filter((r) => Number(r.rank_change)).sort((a, b) => Math.abs(b.rank_change) - Math.abs(a.rank_change)).slice(0, 5);
  const running = comps.filter((c) => c.format === 'DUEL' && c.entered && c.status === 'RUNNING');
  const item = { display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderTop: `1px solid ${t.rule}` };

  return (
    <div style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 32 }}>
      {invites.length > 0 && (
        <section>
          <h3 style={sideH(t)}>Waiting for you</h3>
          <div style={{ marginTop: 8 }}>
            {invites.map((c) => (
              <div key={c.id} style={item}>
                <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{c.created_by_name}</div>
                  <div style={{ fontSize: 13, color: t.mute }}>challenged you, <When c={c} prefix={false} /></div></div>
                <button type="button" onClick={async () => { if (await onJoin(c)) onPlay(c.id); }} style={solid(t)}>Accept</button>
              </div>
            ))}
          </div>
        </section>
      )}
      <section id="rivals">
        <h3 style={sideH(t)}>Rivals and duels</h3>
        <div style={{ marginTop: 8 }}>
          {rivals.map((r) => (
            <div key={r.name} style={item}>
              <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 600 }}>{r.name}</div><div style={{ fontSize: 13, color: t.mute }}>{r.why}</div></div>
              <button type="button" onClick={() => setDuelWith(r.name)} style={r.act === 'Duel' ? solid(t) : ghost(t)}>{r.act}</button>
            </div>
          ))}
          {running.map((c) => (
            <div key={c.id} style={item}>
              <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 600 }}>vs {c.created_by_name === me ? c.invited_name : c.created_by_name}</div>
                <div style={{ fontSize: 13, color: t.mute }}>Duel live, <When c={c} prefix={false} /></div></div>
              <button type="button" onClick={() => onPlay(c.id)} style={ghost(t)}>Play</button>
            </div>
          ))}
          <DuelForm t={t} opponent={duelWith} setOpponent={setDuelWith} onMade={onDuelMade} />
        </div>
      </section>
      <section>
        <h3 style={sideH(t)}>Moves in the last hour</h3>
        <div style={{ marginTop: 8, fontSize: 14 }}>
          {movers.length === 0 && <p style={{ margin: 0, padding: '9px 0', borderTop: `1px solid ${t.rule}`, color: t.mute }}>No one has changed places in the last hour.</p>}
          {movers.map((r) => {
            const you = r.username === me, up = r.rank_change > 0;
            return (
              <div key={r.username} style={{ display: 'flex', gap: 10, padding: '9px 0', borderTop: `1px solid ${t.rule}` }}>
                <span style={{ flex: 1, fontWeight: you ? 600 : 400 }}>{you ? 'You' : r.username} {up ? 'moved up' : 'dropped'} {Math.abs(r.rank_change)} to #{r.rank}</span>
                <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}>1h</span>
              </div>
            );
          })}
        </div>
      </section>
      <section>
        <h3 style={sideH(t)}>Your record</h3>
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '14px 10px', margin: '12px 0 0' }}>
          {[
            ['Duels', record ? `${record.duel_wins}${EN}${record.duel_losses}` : DASH],
            ['Best finish', record?.best_league ? ordinal(record.best_league) : DASH],
            ['Sprint wins', record ? String(record.sprint_wins) : DASH],
            ['Entered', record ? String(record.entered) : DASH],
            ['Credits won', record ? Number(record.credits_won).toLocaleString('en-US', { maximumFractionDigits: 0 }) : DASH],
            ['Credits now', credits == null ? DASH : Number(credits).toLocaleString('en-US', { maximumFractionDigits: 0 })],
          ].map(([k, v]) => (
            <div key={k}>
              <dt style={{ fontSize: 12, color: t.mute }}>{k}</dt>
              <dd style={{ margin: '2px 0 0', fontFamily: COND, fontWeight: 600, fontSize: 22, fontVariantNumeric: 'tabular-nums' }}>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

function DuelForm({ t, opponent, setOpponent, onMade }) {
  const [hours, setHours] = useState(0.25);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [search, setSearch] = useState(null);       // { since, waiting } while in the queue
  const [sugg, setSugg] = useState([]);
  const [open, setOpen] = useState(false);
  const now = useNow(1000);
  const name = opponent || '';
  const lenLabel = (DUEL_LENGTHS.find(([h]) => h === hours) || [0, ''])[1];

  // ---- find a match: join the queue, poll until paired (a practice bot after 20 s)
  const matched = (m) => { setSearch(null); setBusy(false); onMade({ id: m.id, opponent: m.opponent, matched: true, bot: !!m.bot }); };
  const findMatch = async () => {
    setErr(null); setBusy(true);
    const { data, error } = await send('POST', '/api/duels/queue', { hours });
    if (error) { setBusy(false); setErr(ERR[error.error] || 'Could not join the queue.'); return; }
    if (data.matched) { matched(data); return; }
    setSearch({ since: Date.now(), waiting: data.waiting });
  };
  useEffect(() => {
    if (!search) return undefined;
    let live = true;
    const x = setInterval(async () => {
      const { data } = await get('/api/duels/queue');
      if (!live || !data) return;
      if (data.matched) { clearInterval(x); matched(data); }
      else if (!data.queued) { setSearch(null); setBusy(false); }
    }, 3000);
    return () => { live = false; clearInterval(x); };
  }, [search?.since]);   // eslint-disable-line react-hooks/exhaustive-deps
  const cancel = async () => { await send('DELETE', '/api/duels/queue'); setSearch(null); setBusy(false); };
  const botNow = async () => {
    const { data, error } = await send('POST', '/api/duels/bot', { hours });
    if (error) { setErr(ERR[error.error] || 'No practice bot is free.'); return; }
    matched(data);
  };

  // ---- challenge someone: names as you type (empty box = who is available now)
  useEffect(() => {
    if (!open) return undefined;
    const x = setTimeout(async () => {
      const { data } = await get(`/api/players/search?q=${encodeURIComponent(name.trim())}`);
      setSugg(Array.isArray(data) ? data : []);
    }, 200);
    return () => clearTimeout(x);
  }, [name, open]);
  const challenge = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { data, error } = await createDuel({ opponent: name, hours });
    setBusy(false);
    if (error) { setErr(ERR[error.error] || 'Could not start the duel.'); return; }
    setOpponent(null);
    onMade(data);
  };

  const chip = (h, label) => (
    <button key={h} type="button" onClick={() => setHours(h)} aria-pressed={hours === h} disabled={!!search}
            style={{ background: hours === h ? t.chip : 'transparent', color: hours === h ? t.ink : t.mute, border: `1px solid ${hours === h ? t.ink : t.line}`,
                     borderRadius: 4, padding: 6, font: `500 13px ${SANS}`, minHeight: 36, cursor: 'pointer' }}>{label}</button>);
  const tag = (txt, strong) => (
    <span style={{ font: `600 10px ${MONO}`, letterSpacing: '0.06em', textTransform: 'uppercase', padding: '1px 5px', borderRadius: 3,
                   border: `1px solid ${strong ? t.ink : t.line}`, color: strong ? t.ink : t.mute }}>{txt}</span>);

  return (
    <div style={{ borderTop: `1px solid ${t.rule}`, paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div role="group" aria-label="Duel length" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 4 }}>
        {DUEL_LENGTHS.map(([h, label]) => chip(h, label))}
      </div>

      {search ? (
        <div role="status" style={{ border: `1px solid ${t.ink}`, borderRadius: 4, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <strong>Looking for a {lenLabel} opponent</strong>
            <span style={{ marginLeft: 'auto', fontFamily: MONO, fontSize: 13 }}>{span(now - search.since)}</span>
          </div>
          <span style={{ fontSize: 13, color: t.mute }}>
            You will be paired with the next player who searches for the same length. After 20 seconds you get a practice bot instead.
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={botNow} style={{ ...ghost(t), flex: 1 }}>Play a bot now</button>
            <button type="button" onClick={cancel} style={{ ...ghost(t), flex: 1, border: `1px solid ${t.line}` }}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={findMatch} disabled={busy} style={{ ...solid(t), minHeight: 44, opacity: busy ? 0.6 : 1 }}>
          {busy ? 'Joining' : `Find a ${lenLabel} match`}
        </button>
      )}

      <form onSubmit={challenge} style={{ display: 'flex', flexDirection: 'column', gap: 8, position: 'relative' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: t.mute }}>
          Or challenge someone
          <input value={name} onChange={(e) => { setOpponent(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
                 onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Search players" autoComplete="off" spellCheck={false}
                 role="combobox" aria-expanded={open && sugg.length > 0} aria-controls="duel-suggest"
                 style={{ ...field(t), font: `15px ${SANS}` }} />
        </label>
        {open && sugg.length > 0 && (
          <ul id="duel-suggest" role="listbox" style={{ position: 'absolute', top: 62, left: 0, right: 0, zIndex: 5, margin: 0, padding: 4, listStyle: 'none',
                                                         background: t.surface, border: `1px solid ${t.line}`, borderRadius: 4, boxShadow: '0 8px 24px rgba(0,0,0,0.25)' }}>
            {!name.trim() && <li style={{ padding: '6px 8px', fontSize: 11, color: t.mute, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Available now</li>}
            {sugg.map((p) => (
              <li key={p.username} role="option" aria-selected={p.username === name}
                  onMouseDown={(e) => { e.preventDefault(); setOpponent(p.username); setOpen(false); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px', borderRadius: 3, cursor: 'pointer' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: p.online || p.waiting ? t.ink : 'transparent',
                               border: `1px solid ${t.mute}` }} title={p.online ? 'Online' : 'Offline'} />
                <span style={{ fontWeight: 600 }}>{p.username}</span>
                {p.full_name && !p.is_bot && <span style={{ fontSize: 13, color: t.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.full_name}</span>}
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                  {p.is_bot && tag('bot', true)}{p.waiting && tag('looking for a match', true)}{!p.is_bot && !p.waiting && p.online && tag('online')}
                </span>
              </li>
            ))}
          </ul>
        )}
        <button type="submit" disabled={busy || !!search || name.trim().length < 2}
                style={{ ...ghost(t), opacity: busy || !!search || name.trim().length < 2 ? 0.5 : 1 }}>
          {name.trim().length >= 2 ? `Challenge ${name.trim()} (${lenLabel})` : 'Challenge'}
        </button>
      </form>
      {err && <p role="alert" style={{ margin: 0, fontSize: 13, color: t.loss }}>{err}</p>}
      <p style={{ margin: 0, fontSize: 12, color: t.mute }}>$10,000 each, the same prices, best return wins. No fee and no prize: bragging rights only.
        Practice bots are always marked <span style={{ fontFamily: MONO }}>bot</span>.</p>
    </div>
  );
}

// Shared with the play page (CompetePlayPage.jsx).
export { span, usd, pct, tone, cr, qtyFmt, pxFmt, solid, ghost, linkBtn, h2, FORMAT, potOf, rulesFor, dateLabel, useNow, ordinal };
export { UP, DOWN, DASH, MINUS, EN };
