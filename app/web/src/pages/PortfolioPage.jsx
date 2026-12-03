import React, { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, THEMES, money } from '@/v3/theme';
import { portfolio as fetchPortfolio, performance as fetchPerformance, myCompetitions } from '@/v3/api';
import { refreshWallet } from '@/services/walletService';
import useBackgroundChecks from '@/v3/useBackgroundChecks';
import ShareTradeModal from '@/components/ShareTradeModal';

// Portfolio page, from the server account only: /api/me/portfolio (cash, holdings, today),
// /api/me/performance (daily equity curve, worst drop, vs holding BTC) and the order ledger.

const START = 100000;
const UP = '▲', DOWN = '▼', MINUS = '−', DASH = '—';
const KIND = { limit: 'limit', stop: 'stop', auto_stop: 'stop-loss', auto_take: 'take-profit' };
const RANGES = [['1W', 7], ['1M', 30], ['3M', 90], ['All', null]];

const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const arrow = (v) => (v > 1e-9 ? `${UP} ` : v < -1e-9 ? `${DOWN} ` : '');
const usd = (v) => (v == null ? DASH : `$${money(Math.abs(v))}`);
const signedUsd = (v) => (v == null ? DASH : `${arrow(v)}$${money(Math.abs(v))}`);
const pctAbs = (v, d = 2) => (v == null ? DASH : `${Math.abs(v).toFixed(d)}%`);
const qtyFmt = (q) => Number(q).toLocaleString('en-US', { maximumFractionDigits: q >= 100 ? 2 : 6 });
const dayLabel = (iso) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };

export default function PortfolioPage() {
  useBackgroundChecks();
  return <V3Frame title="Portfolio">{({ t, narrow }) => <Portfolio t={t} phone={narrow} />}</V3Frame>;
}

function usePortfolioData() {
  const [pf, setPf] = useState(null);
  const [perf, setPerf] = useState(null);
  const [txs, setTxs] = useState([]);
  const [comps, setComps] = useState([]);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let alive = true;
    const fast = async () => {
      const [{ data, error }, w] = await Promise.all([fetchPortfolio(), refreshWallet().catch(() => null)]);
      if (!alive) return;
      if (data) { setPf(data); setErr(null); } else setErr(error?.message || 'could not load');
      if (w?.loaded) setTxs(w.transactions);
    };
    const slow = async () => {
      const [p, c] = await Promise.all([fetchPerformance(), myCompetitions()]);
      if (!alive) return;
      if (p.data) setPerf(p.data);
      if (c.data) setComps(c.data);
    };
    const onFill = () => { fast(); slow(); };
    fast(); slow();
    const a = setInterval(fast, 15000);
    const b = setInterval(slow, 120000);
    const onWallet = (e) => { if (alive && e.detail?.loaded) setTxs(e.detail.transactions); };
    window.addEventListener('plutus-wallet', onWallet);
    window.addEventListener('autoOrderExecuted', onFill);
    return () => {
      alive = false; clearInterval(a); clearInterval(b);
      window.removeEventListener('plutus-wallet', onWallet);
      window.removeEventListener('autoOrderExecuted', onFill);
    };
  }, []);

  return { pf, perf, txs, comps, err };
}

function Portfolio({ t, phone }) {
  const { pf, perf, txs, comps, err } = usePortfolioData();
  const [range, setRange] = useState('All');
  const [share, setShare] = useState(null);

  if (!pf) {
    return <p style={{ padding: '40px 0', color: err ? t.loss : t.mute, fontFamily: SANS }}>
      {err ? `Could not load your portfolio: ${err}` : 'Loading your portfolio'}
    </p>;
  }

  const allTime = pf.total_pnl;
  const today = pf.today;
  const empty = !pf.order_count;

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 0 }}>
      {/* hero */}
      <section style={{ display: 'flex', gap: 48, alignItems: 'flex-end', padding: phone ? '16px 0 4px' : '28px 0 24px', flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 600, fontSize: phone ? 16 : 20, color: t.mute }}>Portfolio</h1>
          <div style={{ fontFamily: COND, fontWeight: 700, fontSize: phone ? 48 : 76, lineHeight: 1, fontVariantNumeric: 'tabular-nums', marginTop: 4 }}>
            ${money(pf.equity)}
          </div>
          <div style={{ display: 'flex', gap: phone ? 14 : 22, marginTop: phone ? 6 : 10, fontFamily: MONO, fontSize: phone ? 13 : 15, flexWrap: 'wrap' }}>
            <span style={{ color: tone(allTime, t) }}>
              {arrow(allTime)}{phone ? '' : `$${money(Math.abs(allTime))} (`}{pctAbs(pf.total_pnl_pct)}{phone ? '' : ')'} all time
            </span>
            <span style={{ color: tone(today, t) }}>
              {arrow(today)}{phone ? '' : `$${money(Math.abs(today))} (`}{pctAbs(pf.today_pct)}{phone ? '' : ')'} today
            </span>
          </div>
        </div>
        {!phone && (
          <dl style={{ margin: '0 0 4px auto', display: 'grid', gridTemplateColumns: 'auto auto', columnGap: 32, rowGap: 7, fontSize: 14 }}>
            <Stat t={t} k="Cash" v={`$${money(pf.cash)}`} />
            <Stat t={t} k="Invested" v={`$${money(pf.invested)}`} />
            <Stat t={t} k={`Vs holding ${perf?.benchmark?.symbol || 'BTC'}`}
                  v={perf?.vsBenchmarkPct == null ? DASH : `${arrow(perf.vsBenchmarkPct)}${Math.abs(perf.vsBenchmarkPct).toFixed(1)} pts`}
                  color={perf?.vsBenchmarkPct == null ? t.mute : tone(perf.vsBenchmarkPct, t)} />
            <Stat t={t} k="Worst drop" v={perf?.maxDrawdownPct == null ? DASH : `${Math.abs(perf.maxDrawdownPct).toFixed(1)}%`} />
          </dl>
        )}
      </section>

      {empty ? (
        <section style={{ borderTop: `1px solid ${t.line}`, padding: '28px 0 56px' }}>
          <h2 style={h2}>No trades yet</h2>
          <p style={{ color: t.mute, maxWidth: 560, lineHeight: 1.5 }}>
            Your ${money(START, 0)} is all in cash. Every order fills on the server at its own price with a 0.1% fee,
            and this page follows from the first one.
          </p>
          <Link to="/trade" style={{ display: 'inline-block', marginTop: 8, background: t.btnBg, color: t.btnFg, padding: '8px 16px',
                                     borderRadius: 4, textDecoration: 'none', fontSize: 14 }}>Go to Trade</Link>
        </section>
      ) : (
        <>
          <Curve t={t} phone={phone} perf={perf} live={pf.equity} range={range} setRange={setRange} />
          <Holdings t={t} phone={phone} pf={pf} />
        </>
      )}

      <div style={{ display: 'flex', gap: phone ? 32 : 56, padding: phone ? '28px 0 24px' : '36px 0 56px', flexWrap: 'wrap' }}>
        {!empty && <Orders t={t} phone={phone} txs={txs} onShare={setShare} />}
        <Competing t={t} comps={comps} />
      </div>

      {share && <ShareTradeModal open={!!share} trade={share} onClose={() => setShare(null)} />}
    </div>
  );
}

function Stat({ t, k, v, color }) {
  return (
    <>
      <dt style={{ color: t.mute }}>{k}</dt>
      <dd style={{ margin: 0, textAlign: 'right', fontFamily: MONO, color: color || t.ink }}>{v}</dd>
    </>
  );
}

// ---- equity curve ------------------------------------------------------------

function niceStep(span) {
  const raw = span / 3;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

function Curve({ t, phone, perf, live, range, setRange }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const pts = useMemo(() => {
    const c = (perf?.curve || []).map((p) => ({ day: String(p.day).slice(0, 10), value: Number(p.value) }));
    // today's point is the live equity, not the last daily close
    const today = new Date().toISOString().slice(0, 10);
    if (c.length && c.at(-1).day === today) c[c.length - 1] = { day: today, value: live };
    else c.push({ day: today, value: live });
    const n = RANGES.find((r) => r[0] === range)?.[1];
    return n ? c.slice(-(n + 1)) : c;
  }, [perf, live, range]);

  const W = 800, H = 260, PAD = 10;
  const vals = pts.map((p) => p.value);
  let lo = Math.min(...vals, START), hi = Math.max(...vals, START);
  const span0 = hi - lo || Math.max(1, hi * 0.01);
  lo -= span0 * 0.08; hi += span0 * 0.08;
  const y = (v) => PAD + ((hi - v) / (hi - lo)) * (H - 2 * PAD);
  const series = pts.length === 1 ? [pts[0], pts[0]] : pts;
  const x = (i) => (i / (series.length - 1)) * W;
  const d = series.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const base = y(START);
  const area = `${d} L${W},${base.toFixed(1)} L0,${base.toFixed(1)} Z`;
  const boxH = phone ? 150 : 280;
  const px = (v) => (y(v) * boxH) / H;                     // svg units -> label pixels

  const step = niceStep(hi - lo);
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  const nowY = px(live);
  const xi = series.length > 1 ? [0, 1, 2, 3, 4, 5].map((k) => Math.round((k / 5) * (series.length - 1))) : [0];
  const xLabels = [...new Set(xi)].map((i) => series[i].day);
  const label = `Equity since ${dayLabel(pts[0].day)}: low ${money(Math.min(...vals), 0)}, high ${money(Math.max(...vals), 0)}, now ${money(live, 0)}`;

  const rangeButtons = (
    <div style={{ display: 'flex', gap: 2, fontFamily: MONO, fontSize: 12, marginLeft: phone ? 0 : 'auto', marginTop: phone ? 6 : 0 }} role="group" aria-label="Range">
      {RANGES.map(([k]) => (
        <button key={k} type="button" onClick={() => setRange(k)} aria-pressed={range === k}
                style={{ background: range === k ? t.btnBg : 'none', color: range === k ? t.btnFg : t.mute, border: 0,
                         borderRadius: 3, padding: '4px 10px', font: 'inherit', minHeight: 30, cursor: 'pointer' }}>{k}</button>
      ))}
    </div>
  );

  const svg = (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}
         style={{ flex: 1, width: phone ? '100%' : undefined, height: boxH, minWidth: 0, display: 'block' }}>
      <defs>
        <clipPath id={`${uid}u`}><rect x="0" y="0" width={W} height={base} /></clipPath>
        <clipPath id={`${uid}d`}><rect x="0" y={base} width={W} height={H - base + 1} /></clipPath>
      </defs>
      {!phone && (
        <>
          <g stroke={t.rule} strokeWidth="1">{ticks.map((v) => <line key={v} x1="0" x2={W} y1={y(v)} y2={y(v)} />)}</g>
          <path clipPath={`url(#${uid}u)`} fill={t.gain} fillOpacity="0.12" d={area} />
          <path clipPath={`url(#${uid}d)`} fill={t.loss} fillOpacity="0.10" d={area} />
        </>
      )}
      <line x1="0" x2={W} y1={base} y2={base} stroke={t.mute} strokeWidth="1" strokeDasharray={phone ? '4 6' : '2 4'} vectorEffect="non-scaling-stroke" />
      <path clipPath={`url(#${uid}u)`} fill="none" stroke={t.gain} strokeWidth={phone ? 3 : 1.8} d={d} vectorEffect="non-scaling-stroke" />
      <path clipPath={`url(#${uid}d)`} fill="none" stroke={t.loss} strokeWidth={phone ? 3 : 1.8} d={d} vectorEffect="non-scaling-stroke" />
    </svg>
  );

  // The curve has one point per day (UTC). With only one or two, the line is a
  // dot or a near-flat stroke that says nothing - and reads as a crash or a bug.
  const days = new Set(((perf?.curve) || []).map((p) => String(p.day).slice(0, 10)));
  days.add(new Date().toISOString().slice(0, 10));
  if (days.size < 3) {
    const first = [...days].sort()[0];
    return (
      <section style={{ borderTop: phone ? 0 : `1px solid ${t.line}`, padding: phone ? '14px 0 0' : '12px 0 0' }}>
        {!phone && <h2 style={h2}>Since {dayLabel(first)}</h2>}
        <p style={{ color: t.mute, fontSize: 14, margin: '8px 0 0', maxWidth: 560, lineHeight: 1.5 }}>
          Your equity chart adds one point per day, so it needs a few days of trading before the line means anything.
          It started on {dayLabel(first)}.
        </p>
      </section>
    );
  }

  if (phone) {
    return <section style={{ marginTop: 14 }}>{svg}{rangeButtons}</section>;
  }
  return (
    <section style={{ borderTop: `1px solid ${t.line}`, paddingTop: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h2 style={h2}>Since {dayLabel(pts[0].day)}</h2>
        <span style={{ fontSize: 13, color: t.mute }}>Dashed line: your ${money(START, 0)} start</span>
        {rangeButtons}
      </div>
      <div style={{ display: 'flex', gap: 10, paddingTop: 12 }}>
        {svg}
        <div style={{ width: 64, position: 'relative', height: boxH, fontFamily: MONO, fontSize: 11, color: t.mute }} aria-hidden>
          {ticks.filter((v) => Math.abs(px(v) - nowY) > 14).map((v) => (
            <span key={v} style={{ position: 'absolute', top: px(v) - 7 }}>{money(v, 0)}</span>
          ))}
          <span style={{ position: 'absolute', top: nowY - 8, color: t.btnFg, background: t.ink, padding: '1px 4px', borderRadius: 2 }}>
            {money(live, 0)}
          </span>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: MONO, fontSize: 11, color: t.mute, padding: '6px 74px 0 0' }} aria-hidden>
        {xLabels.map((dd, i) => <span key={i}>{dayLabel(dd)}</span>)}
      </div>
    </section>
  );
}

// ---- holdings ----------------------------------------------------------------

function Holdings({ t, phone, pf }) {
  const hs = pf.holdings || [];
  const dark = t === THEMES.dark;
  const shades = dark ? ['#E9E7E2', '#BDBBB6', '#93918D', '#6C6B68', '#4E4D4B'] : ['#111317', '#3A3E45', '#636871', '#8C9199', '#A9AEB5'];
  const investedPct = pf.equity > 0 ? (pf.invested / pf.equity) * 100 : 0;
  const top = hs.slice(0, 4);
  const rest = hs.slice(4);
  const alloc = [
    ...top.map((h, i) => ({ name: h.symbol, pct: h.weight, fill: shades[i] })),
    ...(rest.length === 1 ? [{ name: rest[0].symbol, pct: rest[0].weight, fill: shades[4] }]
      : rest.length ? [{ name: `${rest.length} others`, pct: rest.reduce((s, h) => s + h.weight, 0), fill: shades[4] }] : []),
    { name: 'Cash', pct: pf.equity > 0 ? (pf.cash / pf.equity) * 100 : 100, fill: t.line },
  ].filter((a) => a.pct > 0.005);
  const totalUnreal = hs.reduce((s, h) => s + h.unrealized, 0);
  const totalToday = hs.reduce((s, h) => s + (h.today || 0), 0);

  const head = (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
      <h2 style={{ ...h2, fontSize: phone ? 20 : 22 }}>Holdings</h2>
      <span style={{ fontSize: 13, color: t.mute }}>
        {hs.length} position{hs.length === 1 ? '' : 's'}, {investedPct.toFixed(1)}% invested
      </span>
    </div>
  );

  const bar = (
    <>
      <div role="img" aria-label={`Allocation: ${alloc.map((a) => `${a.name} ${a.pct.toFixed(1)}%`).join(', ')}`}
           style={{ display: 'flex', gap: 2, height: 10, marginTop: 14 }}>
        {alloc.map((a) => <div key={a.name} style={{ width: `${a.pct}%`, background: a.fill }} />)}
      </div>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 8, fontSize: 12, color: t.mute }}>
        {alloc.map((a) => (
          <span key={a.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 8, height: 8, background: a.fill, display: 'block' }} />
            {a.name} <span style={{ fontFamily: MONO, color: t.ink }}>{a.pct.toFixed(1)}%</span>
          </span>
        ))}
      </div>
    </>
  );

  if (phone) {
    return (
      <section style={{ marginTop: 18 }}>
        {head}
        {bar}
        <div style={{ fontSize: 14, marginTop: 8 }}>
          {hs.map((h) => (
            <div key={h.symbol} style={{ display: 'flex', alignItems: 'baseline', padding: '11px 0', borderTop: `1px solid ${t.rule}` }}>
              <span style={{ flex: 1 }}><span style={{ fontWeight: 600 }}>{h.symbol}</span> <span style={{ color: t.mute, fontSize: 13 }}>{qtyFmt(h.quantity)}</span>{h.short && <span title="Sold more than was held, in orders written before the server engine. Buying it back closes it." style={{ color: t.loss, fontSize: 12, marginLeft: 6 }}>short (old data)</span>}</span>
              <span style={{ fontFamily: MONO, marginRight: 12 }}>${money(h.value)}</span>
              <span style={{ fontFamily: MONO, fontSize: 13, color: tone(h.unrealized, t) }}>{arrow(h.unrealized)}{pctAbs(h.unrealized_pct)}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  const th = { fontWeight: 500, fontSize: 12, color: t.mute, padding: '10px 12px', borderBottom: `1px solid ${t.ink}` };
  const td = { padding: '11px 12px', borderBottom: `1px solid ${t.rule}` };
  return (
    <section style={{ paddingTop: 36 }}>
      {head}
      {bar}
      <div style={{ overflowX: 'auto', marginTop: 14 }}>
        <table style={{ width: '100%', minWidth: 860, borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr style={{ textAlign: 'right' }}>
              <th style={{ ...th, padding: '10px 12px 10px 0', textAlign: 'left' }}>Asset</th>
              {['Amount', 'Avg cost', 'Price', 'Value', 'Unrealized', 'Today', 'Weight'].map((h) => <th key={h} style={th}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {hs.map((h) => (
              <tr key={h.symbol} style={{ textAlign: 'right', fontFamily: MONO }}>
                <td style={{ ...td, textAlign: 'left', padding: '12px 12px 12px 0', fontFamily: SANS }}>
                  <span style={{ fontWeight: 600 }}>{h.symbol}</span> <span style={{ color: t.mute }}>{h.name}</span>{h.short && <span title="Sold more than was held, in orders written before the server engine. Buying it back closes it." style={{ color: t.loss, fontSize: 12, marginLeft: 6 }}>short (old data)</span>}
                </td>
                <td style={td}>{qtyFmt(h.quantity)}</td>
                <td style={{ ...td, color: t.mute }}>{money(h.avg_cost)}</td>
                <td style={td}>{money(h.price)}</td>
                <td style={td}>${money(h.value)}</td>
                <td style={{ ...td, color: tone(h.unrealized, t) }}>{signedUsd(h.unrealized)} ({pctAbs(h.unrealized_pct)})</td>
                <td style={{ ...td, color: tone(h.today || 0, t) }}>{h.today == null ? DASH : signedUsd(h.today)}</td>
                <td style={td}>{h.weight.toFixed(1)}%</td>
              </tr>
            ))}
            <tr style={{ textAlign: 'right', fontFamily: MONO, fontWeight: 500 }}>
              <td style={{ textAlign: 'left', padding: '12px 12px 12px 0', fontFamily: SANS }}>Total</td>
              <td /><td /><td />
              <td style={{ padding: 12 }}>${money(pf.invested)}</td>
              <td style={{ padding: 12, color: tone(totalUnreal, t) }}>{signedUsd(totalUnreal)}</td>
              <td style={{ padding: 12, color: tone(totalToday, t) }}>{signedUsd(totalToday)}</td>
              <td style={{ padding: 12 }}>{investedPct.toFixed(1)}%</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 12, color: t.mute, margin: '10px 0 0' }}>
        Realized so far {signedUsd(pf.realized_pnl)} · fees paid ${money(pf.fees_paid)} · {pf.order_count} order{pf.order_count === 1 ? '' : 's'}
      </p>
    </section>
  );
}

// ---- recent orders + competitions ---------------------------------------------

function exportCsv(txs) {
  const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const rows = [['Date', 'Side', 'Symbol', 'Quantity', 'Price', 'Fee', 'Total', 'Order type', 'Realized P/L'],
    ...txs.map((x) => [new Date(x.timestamp).toISOString(), x.type, x.symbol, x.quantity, x.price.toFixed(2), x.fee.toFixed(2),
      (x.type === 'BUY' ? x.totalCost : x.netRevenue).toFixed(2), x.kind, x.pnl == null ? '' : x.pnl.toFixed(2)])];
  const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `plutus-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Orders({ t, phone, txs, onShare }) {
  const recent = txs.slice(0, 5);
  const btn = { background: 'none', border: `1px solid ${t.line}`, borderRadius: 4, padding: '4px 10px', font: `13px ${SANS}`,
                color: t.ink, minHeight: 30, cursor: 'pointer' };
  return (
    <section style={{ flex: '3 1 480px', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
        <h2 style={{ ...h2, fontSize: phone ? 20 : 22 }}>Recent orders</h2>
        <Link to="/history" style={{ marginLeft: 'auto', fontSize: 13, color: t.ink }}>All orders</Link>
        <button type="button" style={btn} onClick={() => exportCsv(txs)} disabled={!txs.length}>Export CSV</button>
      </div>
      <div style={{ fontFamily: MONO, fontSize: 13, marginTop: 8 }}>
        {recent.length === 0 && <p style={{ color: t.mute, fontFamily: SANS }}>Loading orders</p>}
        {phone && recent.map((x) => (
          <div key={x.id} style={{ display: 'grid', gridTemplateColumns: '52px minmax(0, 1fr) auto', gap: 10, padding: '10px 0', borderTop: `1px solid ${t.rule}`, alignItems: 'baseline' }}>
            <span style={{ color: t.mute }}>{dayLabel(x.timestamp)}</span>
            <span style={{ fontFamily: SANS, fontSize: 14, minWidth: 0 }}>
              <span style={{ fontWeight: x.type === 'BUY' ? 600 : 400 }}>{x.type === 'BUY' ? 'Buy' : 'Sell'}</span> {x.symbol}{' '}
              <span style={{ fontFamily: MONO, fontSize: 13, color: t.mute }}>{qtyFmt(x.quantity)} @ {money(x.price)}</span>
            </span>
            <button type="button" onClick={() => onShare(x)}
                    style={{ fontFamily: SANS, fontSize: 12, background: 'none', border: 0, padding: 0, color: t.ink, textDecoration: 'underline', cursor: 'pointer' }}
                    aria-label={`Share ${x.type === 'BUY' ? 'buy' : 'sell'} of ${x.symbol}`}>Share</button>
          </div>
        ))}
        {!phone && recent.map((x) => (
          <div key={x.id} style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', padding: '9px 0', borderTop: `1px solid ${t.rule}`, alignItems: 'baseline' }}>
            <span style={{ color: t.mute }}>{dayLabel(x.timestamp)}</span>
            <span style={{ fontWeight: x.type === 'BUY' ? 600 : 400 }}>{x.type === 'BUY' ? 'Buy' : 'Sell'}{KIND[x.kind] ? <span style={{ color: t.mute, fontWeight: 400 }}> {KIND[x.kind]}</span> : null}</span>
            <span>{x.symbol}</span>
            <span style={{ textAlign: 'right' }}>{qtyFmt(x.quantity)}</span>
            <span style={{ textAlign: 'right' }}>
              {money(x.price)}
              <button type="button" onClick={() => onShare(x)}
                      style={{ fontFamily: SANS, fontSize: 12, marginLeft: 8, background: 'none', border: 0, padding: 0, color: t.ink,
                               textDecoration: 'underline', cursor: 'pointer' }} aria-label={`Share ${x.type === 'BUY' ? 'buy' : 'sell'} of ${x.symbol}`}>Share</button>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function daysLeft(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'ending';
  const d = Math.floor(ms / 86400000);
  if (d >= 1) return `${d} day${d === 1 ? '' : 's'} left`;
  const h = Math.max(1, Math.floor(ms / 3600000));
  return `${h} hour${h === 1 ? '' : 's'} left`;
}

function Competing({ t, comps }) {
  return (
    <section style={{ flex: '2 1 340px', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline' }}>
        <h2 style={h2}>Competing in</h2>
        <Link to="/compete" style={{ marginLeft: 'auto', fontSize: 13, color: t.mute }}>Compete</Link>
      </div>
      <div style={{ fontSize: 14, marginTop: 8 }}>
        {comps.length === 0 && (
          <p style={{ color: t.mute, borderTop: `1px solid ${t.rule}`, paddingTop: 10, margin: 0 }}>
            Not in a competition right now.
          </p>
        )}
        {comps.map((c) => {
          const duel = c.visibility === 'PRIVATE';
          const ret = c.return_pct == null ? null : Number(c.return_pct);
          const upcoming = c.starts_at && new Date(c.starts_at) > new Date();
          return (
            <Link key={c.id} to="/compete" style={{ display: 'flex', gap: 12, padding: '10px 0', borderTop: `1px solid ${t.rule}`,
                                                              color: t.ink, textDecoration: 'none' }}>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {duel ? `Duel vs ${c.opponent || 'invite pending'}` : c.name}
              </span>
              {duel
                ? <span style={{ fontFamily: MONO, color: ret == null ? t.mute : tone(ret, t) }}>{ret == null ? DASH : `${arrow(ret)}${Math.abs(ret).toFixed(1)}%`}</span>
                : <span style={{ fontFamily: MONO }}>{c.rank ? `#${c.rank} of ${c.entrants}` : `${c.entrants} in`}</span>}
              <span style={{ color: t.mute, whiteSpace: 'nowrap' }}>{upcoming ? `starts ${dayLabel(c.starts_at)}` : daysLeft(c.ends_at)}</span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
