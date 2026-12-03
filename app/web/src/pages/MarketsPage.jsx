import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { connectToRealTimeData } from '@/services/marketDataService';
import { getWatchlist, addToWatchlist, removeFromWatchlist } from '@/services/watchlistService';

// Markets (v3 board "V3Markets"), on /api/markets: live price, 24 h change, 7 days of hourly
// closes, market cap and dollar volume - all from the lab's own feed.

const UP = '▲', DOWN = '▼', DASH = '—';
const TABS = [['all', 'All'], ['crypto', 'Crypto'], ['stock', 'Stocks'], ['watch', 'Watchlist']];
const MOVES = [['all', 'All moves'], ['up', 'Gainers'], ['down', 'Losers']];
const CAPS = [['all', 'Any size'], ['L', 'Large'], ['M', 'Mid'], ['S', 'Small']];
const COLS = [['price', 'Price'], ['change_24h_percent', '24h'], [null, 'Last 7 days'], ['market_cap_usd', 'Market cap'], ['volume_24h', 'Volume 24h']];

// Size buckets by market cap: large >= $10B, mid $2B-$10B, small below.
const size = (cap) => (cap == null ? null : cap >= 10e9 ? 'L' : cap >= 2e9 ? 'M' : 'S');
const px = (v) => (v == null ? DASH : money(v, v < 1 ? 4 : 2));
const big = (v) => {
  if (v == null || !Number.isFinite(v) || v <= 0) return DASH;
  const [d, s] = v >= 1e12 ? [1e12, 'T'] : v >= 1e9 ? [1e9, 'B'] : v >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
  const n = v / d;
  return `$${n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)}${s}`;
};
const pctText = (ch) => (ch == null ? DASH : `${ch > 0 ? UP : ch < 0 ? DOWN : ''} ${Math.abs(ch).toFixed(2)}%`);

const KEY = 'plutus_v3_markets';            // this viewer's last tab / filters - a convenience only
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}

export default function MarketsPage() {
  return <V3Frame title="Markets">{({ t, narrow }) => <Markets t={t} phone={narrow} />}</V3Frame>;
}

function Spark({ values, color, label }) {
  if (!values || values.length < 2) {
    return <span aria-label={`${label}: no data`} style={{ display: 'inline-block', width: 92, textAlign: 'center' }}>{DASH}</span>;
  }
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * 92).toFixed(1)},${(36 - ((v - lo) / span) * 32).toFixed(1)}`).join(' ');
  return (
    <svg viewBox="0 0 92 40" role="img" aria-label={label} style={{ width: 92, height: 32, display: 'block', marginLeft: 'auto' }}>
      <path d={d} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Star({ t, on, a, toggle }) {
  return (
    <button type="button" onClick={() => toggle(a)} aria-pressed={on}
            aria-label={on ? `Remove ${a.symbol} from watchlist` : `Add ${a.symbol} to watchlist`}
            style={{ background: 'none', border: 0, fontSize: 18, color: on ? t.brand : t.soft, cursor: 'pointer', width: 30, height: 30, padding: 0 }}>
      {'★'}
    </button>
  );
}

function Markets({ t, phone }) {
  const saved = useMemo(loadPrefs, []);
  const [rows, setRows] = useState(null);
  const [watch, setWatch] = useState(new Set());
  const [q, setQ] = useState('');
  const [tab, setTab] = useState(saved.tab || 'all');
  const [mv, setMv] = useState(saved.mv || 'all');
  const [cap, setCap] = useState(saved.cap || 'all');
  const [pmin, setPmin] = useState('');
  const [pmax, setPmax] = useState('');
  const [sort, setSort] = useState(saved.sort || { key: 'market_cap_usd', dir: -1 });

  useEffect(() => connectToRealTimeData((data) => setRows(data)), []);
  useEffect(() => {
    getWatchlist().then((items) => setWatch(new Set((items || []).map((i) => i.symbol)))).catch(() => {});
  }, []);
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify({ tab, mv, cap, sort })); } catch { /* private mode */ }
  }, [tab, mv, cap, sort]);

  const toggle = async (a) => {
    const on = watch.has(a.symbol);
    const flip = (add) => setWatch((w) => { const n = new Set(w); if (add) n.add(a.symbol); else n.delete(a.symbol); return n; });
    flip(!on);
    let ok = false;
    try {
      const r = on ? await removeFromWatchlist(a.symbol) : await addToWatchlist(a.symbol, a.name);
      ok = r?.success !== false;                            // the service answers {success:false}, it does not throw
    } catch { ok = false; }
    if (!ok) flip(on);                                      // the server said no: undo
  };

  const shown = useMemo(() => {
    if (!rows) return [];
    const needle = q.trim().toLowerCase();
    const lo = pmin === '' ? NaN : Number(pmin.replace(/,/g, ''));
    const hi = pmax === '' ? NaN : Number(pmax.replace(/,/g, ''));
    return rows
      .filter((a) => (tab === 'all' || (tab === 'watch' ? watch.has(a.symbol) : a.type === tab)))
      .filter((a) => mv === 'all' || (mv === 'up' ? a.change_24h_percent > 0 : a.change_24h_percent < 0))
      .filter((a) => cap === 'all' || size(a.market_cap_usd) === cap)
      .filter((a) => (Number.isNaN(lo) || a.price >= lo) && (Number.isNaN(hi) || a.price <= hi))
      .filter((a) => !needle || a.symbol.toLowerCase().includes(needle) || (a.name || '').toLowerCase().includes(needle))
      .sort((x, y) => {
        const a = x[sort.key], b = y[sort.key];
        if (a == null && b == null) return 0;
        if (a == null) return 1;
        if (b == null) return -1;
        return (a - b) * sort.dir;
      });
  }, [rows, watch, q, tab, mv, cap, pmin, pmax, sort]);

  const chip = (on) => ({ background: on ? t.btnBg : 'transparent', color: on ? t.btnFg : t.ink, border: `1px solid ${on ? t.btnBg : t.line}`,
                          borderRadius: 4, padding: '5px 12px', font: `13px ${SANS}`, minHeight: 32, cursor: 'pointer', whiteSpace: 'nowrap' });
  const input = { border: `1px solid ${t.line}`, borderRadius: 4, background: t.surface, color: t.ink };
  const sortBy = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: -1 }));
  const anyFilter = q || mv !== 'all' || cap !== 'all' || pmin || pmax;
  const emptyText = !rows ? 'Loading prices'
    : tab === 'watch' && watch.size === 0 ? 'Your watchlist is empty. Star an asset to keep it here.'
      : anyFilter ? 'Nothing matches these filters.' : 'No prices from the feed right now.';
  const tone = (ch) => (ch > 0 ? t.gain : ch < 0 ? t.loss : t.mute);

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 0 }}>
      <section style={{ display: 'flex', alignItems: 'flex-end', gap: phone ? 12 : 24, padding: phone ? '16px 0 12px' : '28px 0 18px', flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: phone ? 36 : 52, lineHeight: 1 }}>Markets</h1>
        <label style={{ marginLeft: phone ? 0 : 'auto', flex: phone ? '1 1 100%' : '0 1 380px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: t.mute }}>
          Search
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or symbol" type="search"
                 style={{ ...input, padding: '10px 12px', font: `15px ${SANS}` }} />
        </label>
      </section>

      <div style={{ display: 'flex', gap: phone ? 4 : 28, alignItems: 'center', flexWrap: 'wrap', borderBottom: `1px solid ${t.line}` }}>
        <div role="tablist" aria-label="Asset type" style={{ display: 'flex', gap: 22, fontSize: 15, overflowX: 'auto' }}>
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)}
                    style={{ background: 'none', border: 0, borderBottom: `3px solid ${tab === k ? t.brand : 'transparent'}`, padding: '8px 0',
                             font: 'inherit', fontWeight: tab === k ? 600 : 400, color: tab === k ? t.ink : t.mute, minHeight: 40, cursor: 'pointer',
                             whiteSpace: 'nowrap' }}>
              {label}{k === 'watch' && watch.size ? <span style={{ fontFamily: MONO, fontSize: 12, color: t.mute }}> {watch.size}</span> : null}
            </button>
          ))}
        </div>
        {/* on a phone the filters scroll sideways, without a visible scrollbar */}
        <style>{'.v3-filters::-webkit-scrollbar{display:none}'}</style>
        <div className="v3-filters"
             style={{ marginLeft: phone ? 0 : 'auto', display: 'flex', gap: 6, flexWrap: phone ? 'nowrap' : 'wrap', padding: '6px 0', alignItems: 'center',
                      overflowX: phone ? 'auto' : 'visible', width: phone ? '100%' : 'auto', scrollbarWidth: 'none' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: t.mute, whiteSpace: 'nowrap' }}>
            Price
            <input aria-label="Minimum price" value={pmin} onChange={(e) => setPmin(e.target.value)} placeholder="Min" inputMode="decimal"
                   style={{ ...input, width: 70, padding: '5px 8px', font: `13px ${MONO}` }} />
            to
            <input aria-label="Maximum price" value={pmax} onChange={(e) => setPmax(e.target.value)} placeholder="Max" inputMode="decimal"
                   style={{ ...input, width: 70, padding: '5px 8px', font: `13px ${MONO}` }} />
          </label>
          <span style={{ width: 12, flex: 'none' }} />
          {MOVES.map(([k, label]) => <button key={k} type="button" aria-pressed={mv === k} onClick={() => setMv(k)} style={chip(mv === k)}>{label}</button>)}
          <span style={{ width: 12, flex: 'none' }} />
          {CAPS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={cap === k} onClick={() => setCap(k)} style={chip(cap === k)}
                    title={k === 'L' ? 'Market cap $10B and up' : k === 'M' ? '$2B to $10B' : k === 'S' ? 'Under $2B' : undefined}>{label}</button>
          ))}
        </div>
      </div>

      <section style={{ padding: phone ? '0 0 24px' : '6px 0 56px' }}>
        {phone ? (
          <div>
            {shown.map((a) => (
              <div key={a.symbol} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: `1px solid ${t.rule}` }}>
                <Star t={t} on={watch.has(a.symbol)} a={a} toggle={toggle} />
                <Link to="/trade" state={{ asset: a.symbol }} style={{ flex: 1, minWidth: 0, color: t.ink, textDecoration: 'none' }}>
                  <div style={{ fontWeight: 600 }}>{a.symbol}</div>
                  <div style={{ color: t.mute, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</div>
                </Link>
                <div style={{ textAlign: 'right', fontFamily: MONO }}>
                  <div>{px(a.price)}</div>
                  <div style={{ fontSize: 13, color: tone(a.change_24h_percent) }}>{pctText(a.change_24h_percent)}</div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: 980, borderCollapse: 'collapse', fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: 'right' }}>
                  <th style={{ width: 34, borderBottom: `1px solid ${t.ink}` }}><span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>Watch</span></th>
                  <th style={{ fontWeight: 500, fontSize: 12, color: t.mute, padding: '10px 12px 10px 0', borderBottom: `1px solid ${t.ink}`, textAlign: 'left' }}>Asset</th>
                  {COLS.map(([key, label]) => (
                    <th key={label} aria-sort={key && sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}
                        style={{ fontWeight: 500, fontSize: 12, color: t.mute, padding: '10px 12px', borderBottom: `1px solid ${t.ink}` }}>
                      {key ? (
                        <button type="button" onClick={() => sortBy(key)}
                                style={{ background: 'none', border: 0, padding: 0, font: 'inherit', color: sort.key === key ? t.ink : t.mute, cursor: 'pointer' }}>
                          {label}{sort.key === key ? (sort.dir > 0 ? ` ${UP}` : ` ${DOWN}`) : ''}
                        </button>
                      ) : label}
                    </th>
                  ))}
                  <th style={{ borderBottom: `1px solid ${t.ink}` }} />
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => {
                  const s = a.spark7;
                  const wk = s ? s[s.length - 1] - s[0] : 0;
                  const td = { padding: '10px 12px', borderBottom: `1px solid ${t.rule}`, fontFamily: MONO };
                  return (
                    <tr key={a.symbol} style={{ textAlign: 'right' }}>
                      <td style={{ textAlign: 'left', padding: '10px 0', borderBottom: `1px solid ${t.rule}` }}>
                        <Star t={t} on={watch.has(a.symbol)} a={a} toggle={toggle} />
                      </td>
                      <td style={{ textAlign: 'left', padding: '10px 12px 10px 0', borderBottom: `1px solid ${t.rule}` }}>
                        <Link to="/trade" state={{ asset: a.symbol }} style={{ color: t.ink, textDecoration: 'none' }}>
                          <span style={{ fontWeight: 600 }}>{a.symbol}</span> <span style={{ color: t.mute }}>{a.name}</span>
                        </Link>
                        {a.is_stale && (
                          <span title={`Last price ${new Date(a.last_updated).toLocaleString()}`} style={{ marginLeft: 8, fontSize: 12, color: t.mute }}>
                            {a.type === 'stock' ? 'market closed' : 'delayed'}
                          </span>
                        )}
                      </td>
                      <td style={td}>{px(a.price)}</td>
                      <td style={{ ...td, color: tone(a.change_24h_percent) }}>{pctText(a.change_24h_percent)}</td>
                      <td style={{ ...td, padding: '6px 12px' }}>
                        <Spark values={s} color={wk >= 0 ? t.gain : t.loss}
                               label={s ? `${a.symbol} last 7 days: ${wk >= 0 ? 'up' : 'down'} ${Math.abs((wk / s[0]) * 100).toFixed(1)}%` : `${a.symbol} last 7 days`} />
                      </td>
                      <td style={td}>{big(a.market_cap_usd)}</td>
                      <td style={{ ...td, color: t.mute }} title={a.type === 'stock' ? 'Last trading session' : 'Last 24 hours'}>{big(a.volume_24h)}</td>
                      <td style={{ padding: '10px 0 10px 12px', borderBottom: `1px solid ${t.rule}` }}>
                        <Link to="/trade" state={{ asset: a.symbol }}
                              style={{ display: 'inline-block', border: `1px solid ${t.ink}`, borderRadius: 4, padding: '6px 14px', fontWeight: 600,
                                       color: t.ink, textDecoration: 'none' }}>Trade</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {shown.length === 0 && <p style={{ padding: '24px 0', color: t.mute }}>{emptyText}</p>}
        {rows && rows.length > 0 && (
          <p style={{ fontSize: 12, color: t.mute, margin: '12px 0 0' }}>
            {shown.length} of {rows.length} assets · prices refresh every 15 s · volume: crypto last 24 h, stocks last session
          </p>
        )}
      </section>
    </div>
  );
}
