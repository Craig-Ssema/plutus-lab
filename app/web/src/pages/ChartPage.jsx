import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { get } from '@/v3/api';

// Advanced chart (v3 board "V3Chart") at /chart/:symbol.

const RANGES = [
  ['1D', '5-minute candles, last day'], ['5D', 'hourly candles, last 5 days'], ['1M', 'daily candles, last month'],
  ['3M', 'daily candles, last 3 months'], ['1Y', 'daily candles, last year'], ['5Y', 'weekly candles, last 5 years'],
];
const UP = '▲', DOWN = '▼';
const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const px = (v) => (v == null || !Number.isFinite(v) ? '—' : money(v, Math.abs(v) < 1 ? 4 : 2));

function sma(vals, n) { return vals.map((_, i) => (i < n - 1 ? null : vals.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n)); }
function ema(vals, n) { const k = 2 / (n + 1); let e = null; return vals.map((v) => (e = e == null ? v : v * k + e * (1 - k))); }
function macd(closes) {
  const m = ema(closes, 12).map((v, i) => v - ema(closes, 26)[i]);
  const s = ema(m, 9);
  return m.map((v, i) => ({ macd: v, signal: s[i], hist: v - s[i] }));
}

export default function ChartPage() {
  const { symbol } = useParams();
  return <V3Frame title={`${String(symbol).toUpperCase()} chart`}>{({ t, narrow }) => <Chart t={t} phone={narrow} symbol={String(symbol).toUpperCase()} />}</V3Frame>;
}

function Chart({ t, phone, symbol }) {
  const navigate = useNavigate();
  const [assets, setAssets] = useState([]);
  const [range, setRange] = useState('5D');
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [on, setOn] = useState({ ma20: true, ma50: false, vol: true, macd: false });
  const [live, setLive] = useState(true);
  const [hover, setHover] = useState(null);
  const svgRef = useRef(null);

  useEffect(() => {
    let alive = true;
    const load = () => get('/api/markets').then(({ data: d }) => { if (alive && d) setAssets((d.assets || d).filter((a) => a.symbol)); });
    load();
    const x = live ? setInterval(load, 30000) : null;
    return () => { alive = false; if (x) clearInterval(x); };
  }, [live]);

  useEffect(() => {
    let alive = true;
    setData(null); setErr(null); setHover(null);
    const load = () => get(`/api/charts/${encodeURIComponent(symbol)}?timeframe=${range}`).then(({ data: d, error }) => {
      if (!alive) return;
      if (d) setData(d); else setErr(error?.status === 404 ? 'No such asset on Plutus.' : error?.message || 'Could not load the chart.');
    });
    load();
    const x = live ? setInterval(load, range === '1D' ? 30000 : 120000) : null;
    return () => { alive = false; if (x) clearInterval(x); };
  }, [symbol, range, live]);

  const a = assets.find((x) => x.symbol === symbol);
  const toC = (rows) => (rows || []).map((r) => ({
    t: r.timestamp ?? Date.parse(r.time), o: Number(r.open), h: Number(r.high), l: Number(r.low), c: Number(r.close),
    v: r.volume == null ? null : Number(r.volume),
  })).filter((r) => [r.o, r.h, r.l, r.c].every(Number.isFinite));
  // The API sends `warmup` (history before the window) so MA 50 and MACD are correct from the first
  // candle shown.
  const warm = useMemo(() => toC(data?.warmup), [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const candles = useMemo(() => toC(data?.ohlcv), [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const W0 = warm.length;
  const allCloses = useMemo(() => warm.concat(candles).map((c) => c.c), [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const ma20 = useMemo(() => sma(allCloses, 20).slice(W0), [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const ma50 = useMemo(() => sma(allCloses, 50).slice(W0), [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const md = useMemo(() => (allCloses.length > 30 ? macd(allCloses).slice(W0) : []), [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Stocks trade 09:30-16:00 New York time on weekdays; mark where each session starts.
  const stock = data?.market === 'stock';
  const nyDay = (ms) => new Date(ms).toLocaleDateString('en-US', { timeZone: 'America/New_York' });
  const sessionStarts = stock && (range === '5D' || range === '1D')
    ? candles.map((c, i) => (i > 0 && nyDay(c.t) !== nyDay(candles[i - 1].t) ? i : null)).filter((i) => i != null) : [];

  const first = candles[0]?.o, last = Number.isFinite(Number(a?.price)) ? Number(a.price) : candles.at(-1)?.c;
  const chg = first && last ? ((last - first) / first) * 100 : null;

  const toggle = (k, label, swatch) => (
    <button key={k} type="button" aria-pressed={on[k]} onClick={() => setOn({ ...on, [k]: !on[k] })}
            style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'transparent', color: t.ink, border: `1px solid ${on[k] ? t.ink : t.line}`,
                     borderRadius: 4, padding: '6px 10px', font: `13px ${SANS}`, minHeight: 34, cursor: 'pointer', opacity: on[k] ? 1 : 0.7 }}>
      <span aria-hidden="true" style={{ width: 12, height: 3, background: swatch }} />{label}
    </button>
  );

  // ---- geometry
  const W = 1270, PLOT = 1200, H = phone ? 320 : 440, VOLH = on.vol ? 70 : 0, TOP = 8;
  const priceH = H - VOLH - 30;
  const n = candles.length;
  const step = n ? PLOT / n : 1, bw = Math.max(1, Math.min(14, step * 0.64));
  const vis = (arr) => arr.filter((v) => v != null);
  const lows = candles.map((c) => c.l).concat(on.ma20 ? vis(ma20) : [], on.ma50 ? vis(ma50) : []);
  const highs = candles.map((c) => c.h).concat(on.ma20 ? vis(ma20) : [], on.ma50 ? vis(ma50) : []);
  let lo = Math.min(...lows), hi = Math.max(...highs);
  const pad = (hi - lo || hi * 0.01) * 0.06; lo -= pad; hi += pad;
  const y = (v) => TOP + ((hi - v) / (hi - lo)) * (priceH - TOP);
  const x = (i) => i * step + step / 2;
  const vmax = Math.max(1, ...candles.map((c) => c.v || 0));
  const ticks = n ? Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * (i + 0.5)) / 5) : [];
  const line = (arr) => arr.map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean)
    .map((p, i) => `${i ? 'L' : 'M'}${p}`).join(' ');
  const fmtT = (ms) => new Date(ms).toLocaleString('en-US', range === '1D' || range === '5D'
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', year: 'numeric' });
  const onMove = (e) => {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r || !n) return;
    const i = Math.floor((((e.clientX - r.left) / r.width) * W) / step);
    setHover(i >= 0 && i < n ? i : null);
  };
  const hc = hover != null ? candles[hover] : candles.at(-1);

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 40 }}>
      <section style={{ display: 'flex', alignItems: 'baseline', gap: 16, padding: phone ? '16px 0 10px' : '22px 0 14px', flexWrap: 'wrap' }}>
        <select aria-label="Asset" value={symbol} onChange={(e) => navigate(`/chart/${e.target.value}`)}
                style={{ font: `700 ${phone ? 26 : 34}px ${COND}`, color: t.ink, background: 'transparent', border: 0, cursor: 'pointer', padding: 0 }}>
          {(assets.length ? assets : [{ symbol }]).map((x2) => <option key={x2.symbol} value={x2.symbol}>{x2.symbol}/USD</option>)}
        </select>
        <span style={{ fontFamily: MONO, fontSize: phone ? 20 : 26 }}>{px(last)}</span>
        {chg != null && <span style={{ fontFamily: MONO, fontSize: 14, color: tone(chg, t) }}>{chg > 0 ? UP : chg < 0 ? DOWN : ''} {Math.abs(chg).toFixed(2)}% over this range</span>}
        {a?.name && <span style={{ color: t.mute, fontSize: 14 }}>{a.name}</span>}
        <Link to={`/trade?symbol=${symbol}`} style={{ marginLeft: phone ? 0 : 'auto', background: t.btnBg, color: t.btnFg, padding: '10px 18px', borderRadius: 4, fontWeight: 600, textDecoration: 'none' }}>Trade {symbol}</Link>
      </section>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', paddingBottom: 10, borderBottom: `1px solid ${t.line}` }}>
        <div role="group" aria-label="Range" style={{ display: 'flex', gap: 2, fontFamily: MONO, fontSize: 13 }}>
          {RANGES.map(([k]) => (
            <button key={k} type="button" aria-pressed={range === k} onClick={() => setRange(k)}
                    style={{ background: range === k ? t.btnBg : 'transparent', color: range === k ? t.btnFg : t.mute, border: 0, borderRadius: 3, padding: '6px 11px', font: 'inherit', minHeight: 34, cursor: 'pointer' }}>{k}</button>
          ))}
        </div>
        <span style={{ width: 1, height: 22, background: t.line, margin: '0 6px' }} />
        {toggle('ma20', 'MA 20', t.brand)}{toggle('ma50', 'MA 50', t.ink)}{toggle('vol', 'Volume', t.mute)}{toggle('macd', 'MACD', t.soft)}
        <button type="button" aria-pressed={live} onClick={() => setLive(!live)}
                style={{ marginLeft: phone ? 0 : 'auto', background: live ? t.btnBg : 'transparent', color: live ? t.btnFg : t.ink, border: `1px solid ${t.ink}`, borderRadius: 4,
                         padding: '6px 12px', font: `600 13px ${SANS}`, minHeight: 34, cursor: 'pointer' }}>{live ? 'Live, updating' : 'Paused'}</button>
      </div>

      <div style={{ display: 'flex', gap: 18, fontFamily: MONO, fontSize: 12, color: t.mute, padding: '8px 0', flexWrap: 'wrap', minHeight: 18 }}>
        {hc && <>
          <span style={{ color: t.ink }}>{fmtT(hc.t)}</span>
          <span>O {px(hc.o)}</span><span>H {px(hc.h)}</span><span>L {px(hc.l)}</span>
          <span style={{ color: tone(hc.c - hc.o, t) }}>C {px(hc.c)}</span>
          {hc.v != null && <span>Vol {Number(hc.v).toLocaleString('en-US', { maximumFractionDigits: 0 })}</span>}
          {on.ma20 && ma20[hover ?? n - 1] != null && <span style={{ color: t.brand }}>MA20 {px(ma20[hover ?? n - 1])}</span>}
          {on.ma50 && ma50[hover ?? n - 1] != null && <span style={{ color: t.ink }}>MA50 {px(ma50[hover ?? n - 1])}</span>}
        </>}
      </div>

      {err ? <p style={{ color: t.loss, padding: '40px 0' }}>{err}</p>
        : !data ? <div style={{ height: H, display: 'grid', placeItems: 'center', color: t.mute }}>Loading candles</div>
        : n < 2 ? <div style={{ height: H, display: 'grid', placeItems: 'center', color: t.mute }}>Not enough candles for this range yet.</div>
        : (
          <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" onMouseMove={onMove} onMouseLeave={() => setHover(null)}
               aria-label={`${symbol}, ${RANGES.find((r) => r[0] === range)[1]}: from ${px(first)} to ${px(candles.at(-1).c)}`}
               style={{ width: '100%', height: H, display: 'block', cursor: 'crosshair' }}>
            {ticks.map((v) => (
              <g key={v}>
                <line x1="0" y1={y(v)} x2={PLOT} y2={y(v)} stroke={t.rule} vectorEffect="non-scaling-stroke" />
                <text x={PLOT + 6} y={y(v) + 4} fontSize="12" fontFamily="IBM Plex Mono" fill={t.mute}>{px(v)}</text>
              </g>
            ))}
            {candles.map((c, i) => {
              const col = c.c >= c.o ? t.gain : t.loss;
              const top = y(Math.max(c.o, c.c)), bot = y(Math.min(c.o, c.c));
              return (
                <g key={c.t}>
                  <line x1={x(i)} y1={y(c.h)} x2={x(i)} y2={y(c.l)} stroke={col} strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                  <rect x={x(i) - bw / 2} y={top} width={bw} height={Math.max(1, bot - top)} fill={col} />
                  {on.vol && c.v != null && <rect x={x(i) - bw / 2} y={H - 22 - (c.v / vmax) * (VOLH - 8)} width={bw} height={(c.v / vmax) * (VOLH - 8)} fill={col} fillOpacity="0.35" />}
                </g>
              );
            })}
            {sessionStarts.map((i) => (
              <g key={'s' + i}>
                <line x1={x(i) - step / 2} y1={0} x2={x(i) - step / 2} y2={H - 22} stroke={t.line} strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
                {range === '5D' && <text x={x(i) - step / 2 + 4} y={12} fontSize="11" fontFamily="IBM Plex Mono" fill={t.mute}>{new Date(candles[i].t).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' })}</text>}
              </g>
            ))}
            {on.ma20 && <path d={line(ma20)} fill="none" stroke={t.brand} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />}
            {on.ma50 && <path d={line(ma50)} fill="none" stroke={t.ink} strokeWidth="1.6" strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />}
            {on.vol && <line x1="0" y1={H - 22 - VOLH} x2={PLOT} y2={H - 22 - VOLH} stroke={t.line} vectorEffect="non-scaling-stroke" />}
            {hover != null && <line x1={x(hover)} y1={0} x2={x(hover)} y2={H - 22} stroke={t.mute} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />}
            <text x="0" y={H - 4} fontSize="12" fontFamily="IBM Plex Mono" fill={t.mute}>{fmtT(candles[0].t)}</text>
            <text x={PLOT} y={H - 4} fontSize="12" fontFamily="IBM Plex Mono" fill={t.mute} textAnchor="end">{fmtT(candles.at(-1).t)}</text>
          </svg>
        )}

      {on.macd && md.length > 0 && n >= 2 && <Macd t={t} md={md} step={step} hover={hover} />}
      {on.macd && md.length === 0 && data && <p style={{ fontSize: 13, color: t.mute }}>MACD needs at least 30 candles; pick a longer range.</p>}

      <p style={{ fontSize: 12, color: t.mute, marginTop: 10 }}>
        {stock && range === '1D' ? '5-minute candles, latest trading session' : stock && range === '5D' ? 'hourly candles, last 5 trading sessions' : RANGES.find((r) => r[0] === range)[1]}.{' '}
        {stock && 'US stocks trade 9:30 AM to 4:00 PM New York time on weekdays, so nights and weekends have no candles. '}
        {data?.source ? `Source: ${data.source}. ` : ''}MA 20 and MA 50 are simple averages of the last 20 and 50 closes; MACD is 12, 26, 9.
      </p>
    </div>
  );
}

function Macd({ t, md, step, hover }) {
  const W = 1270, PLOT = 1200, H = 120;
  const vals = md.flatMap((m) => [m.macd, m.signal, m.hist]);
  const m = Math.max(...vals.map(Math.abs)) || 1;
  const y = (v) => H / 2 - (v / m) * (H / 2 - 6);
  const x = (i) => i * step + step / 2;
  const path = (k) => md.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r[k]).toFixed(1)}`).join(' ');
  const cur = md[hover ?? md.length - 1];
  return (
    <div style={{ borderTop: `1px solid ${t.line}`, marginTop: 6 }}>
      <div style={{ fontFamily: MONO, fontSize: 12, color: t.mute, padding: '6px 0' }}>MACD 12, 26, 9 {cur && <>&nbsp; MACD {cur.macd.toFixed(2)} &nbsp; signal {cur.signal.toFixed(2)} &nbsp; histogram {cur.hist.toFixed(2)}</>}</div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" style={{ width: '100%', height: H, display: 'block' }}>
        <line x1="0" y1={H / 2} x2={PLOT} y2={H / 2} stroke={t.rule} vectorEffect="non-scaling-stroke" />
        {md.map((r, i) => <rect key={i} x={x(i) - Math.max(1, step * 0.3)} y={Math.min(y(r.hist), H / 2)} width={Math.max(1, step * 0.6)} height={Math.abs(y(r.hist) - H / 2)} fill={r.hist >= 0 ? t.gain : t.loss} fillOpacity="0.5" />)}
        <path d={path('macd')} fill="none" stroke={t.ink} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <path d={path('signal')} fill="none" stroke={t.brand} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
