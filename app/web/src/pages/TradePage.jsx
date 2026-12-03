import React, { useEffect, useId, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { get } from '@/v3/api';
import { connectToRealTimeData } from '@/services/marketDataService';
import { getWatchlist, addToWatchlist, removeFromWatchlist } from '@/services/watchlistService';
import { buyAsset, sellAsset, refreshWallet } from '@/services/walletService';
import { addStopLoss, addTakeProfit, getActiveOrdersForSymbol, removeAutoOrder } from '@/services/stopLossTakeProfitService';
import { addPriceAlert } from '@/services/priceAlertsService';
import useBackgroundChecks from '@/v3/useBackgroundChecks';

// Trade (v3 board "V3Trade").

const UP = '▲', DOWN = '▼', DASH = '—';
const RANGES = ['1D', '5D', '1M', '1Y'];
const FEE = 0.001;
const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const arrow = (v) => (v > 1e-9 ? `${UP} ` : v < -1e-9 ? `${DOWN} ` : '');
const px = (v) => (v == null || !Number.isFinite(v) ? DASH : money(v, v < 1 ? 4 : 2));
const qty = (q) => Number(q).toLocaleString('en-US', { maximumFractionDigits: q >= 100 ? 2 : 6 });
const num = (s) => { const n = Number(String(s ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : NaN; };
const h2 = { margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' };

export default function TradePage() {
  useBackgroundChecks();
  return <V3Frame title="Trade">{({ t, narrow }) => <Trade t={t} phone={narrow} />}</V3Frame>;
}

function Trade({ t, phone }) {
  const location = useLocation();
  const navigate = useNavigate();
  const initial = (location.state?.asset || new URLSearchParams(location.search).get('symbol') || 'BTC').toUpperCase();
  const [sym, setSym] = useState(initial);
  const [assets, setAssets] = useState(null);
  const [watch, setWatch] = useState(new Set());
  const [wallet, setWallet] = useState(null);

  useEffect(() => { if (location.state?.asset) setSym(location.state.asset.toUpperCase()); }, [location.state?.asset]);
  useEffect(() => connectToRealTimeData((d) => setAssets(d)), []);
  useEffect(() => { getWatchlist().then((w) => setWatch(new Set((w || []).map((i) => i.symbol)))).catch(() => {}); }, []);
  useEffect(() => {
    let alive = true;
    const load = () => refreshWallet().then((w) => { if (alive && w.loaded) setWallet(w); }).catch(() => {});
    const on = (e) => { if (alive && e.detail?.loaded) setWallet(e.detail); };
    load();
    window.addEventListener('plutus-wallet', on);
    const id = setInterval(load, 15000);
    return () => { alive = false; clearInterval(id); window.removeEventListener('plutus-wallet', on); };
  }, []);

  const a = assets?.find((x) => x.symbol === sym);
  const pick = (s) => { setSym(s); navigate('/trade', { replace: true, state: { asset: s } }); };

  if (!assets) return <p style={{ padding: '40px 0', color: t.mute, fontFamily: SANS }}>Loading prices</p>;
  if (!a) {
    return (
      <p style={{ padding: '40px 0', color: t.mute, fontFamily: SANS }}>
        {sym} is not traded here. <button type="button" onClick={() => pick('BTC')} style={{ ...linkBtn(t) }}>Trade BTC</button>
      </p>
    );
  }

  const starOn = watch.has(sym);
  const toggleStar = async () => {
    const flip = (on) => setWatch((w) => { const n = new Set(w); if (on) n.add(sym); else n.delete(sym); return n; });
    flip(!starOn);
    let ok = false;
    try { const r = starOn ? await removeFromWatchlist(sym) : await addToWatchlist(sym, a.name); ok = r?.success !== false; } catch { ok = false; }
    if (!ok) flip(starOn);
  };

  const ch = a.change_24h_percent;
  const prevClose = ch == null ? null : a.price / (1 + ch / 100);
  const dayMove = prevClose == null ? null : a.price - prevClose;
  const holding = wallet?.holdings?.[sym];

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 0 }}>
      <section style={{ display: 'flex', alignItems: 'flex-end', gap: 24, padding: phone ? '16px 0 12px' : '24px 0 16px', flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 600, fontSize: phone ? 28 : 34 }}>{a.name}</h1>
            <AssetPicker t={t} assets={assets} sym={sym} onPick={pick} />
            <button type="button" onClick={toggleStar} aria-pressed={starOn} aria-label={starOn ? 'Remove from watchlist' : 'Add to watchlist'}
                    style={ghost(t)}><span style={{ color: starOn ? t.brand : t.mute }}>{'★'}</span> {starOn ? 'Watching' : 'Watch'}</button>
            <AlertButton t={t} a={a} />
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, marginTop: 2, flexWrap: 'wrap' }}>
            <span style={{ fontFamily: COND, fontWeight: 700, fontSize: phone ? 40 : 56, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>${px(a.price)}</span>
            {dayMove != null && (
              <span style={{ fontFamily: MONO, fontSize: 15, color: tone(dayMove, t) }}>
                {arrow(dayMove)}${px(Math.abs(dayMove))} ({Math.abs(ch).toFixed(2)}%) {a.type === 'stock' ? 'since last close' : '24 h'}
              </span>
            )}
            {a.is_stale && <span style={{ fontSize: 13, color: t.mute }}>{a.type === 'stock' ? 'market closed - last price' : 'price delayed'}</span>}
          </div>
        </div>
      </section>

      <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap', paddingBottom: 40 }}>
        <section style={{ flex: '999 1 640px', minWidth: 0 }}>
          <PriceChart t={t} phone={phone} a={a} prevClose={prevClose} />
        </section>
        <Ticket t={t} a={a} wallet={wallet} holding={holding} />
      </div>

      <div style={{ display: 'flex', gap: phone ? 32 : 48, flexWrap: 'wrap', paddingBottom: 48 }}>
        <Watchlist t={t} assets={assets} watch={watch} sym={sym} onPick={pick} />
        <Fills t={t} sym={sym} />
        <Yours t={t} a={a} holding={holding} />
      </div>
    </div>
  );
}

const ghost = (t) => ({ background: 'none', border: `1px solid ${t.line}`, borderRadius: 4, padding: '4px 10px', font: `13px ${SANS}`,
                        color: t.ink, minHeight: 32, cursor: 'pointer' });
const linkBtn = (t) => ({ background: 'none', border: 0, padding: 0, font: 'inherit', color: t.ink, textDecoration: 'underline', cursor: 'pointer' });
const field = (t) => ({ border: `1px solid ${t.line}`, borderRadius: 4, padding: 9, font: `16px ${MONO}`, background: t.surface, color: t.ink,
                        minWidth: 0, width: '100%', boxSizing: 'border-box' });

function AssetPicker({ t, assets, sym, onPick }) {
  return (
    <label style={{ color: t.mute, fontSize: 14 }}>
      <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>Asset</span>
      <select value={sym} onChange={(e) => onPick(e.target.value)}
              style={{ ...ghost(t), color: t.mute, background: t.bg, fontFamily: MONO }}>
        {assets.map((x) => <option key={x.symbol} value={x.symbol}>{x.symbol}{x.type === 'crypto' ? '/USD' : ''}</option>)}
      </select>
    </label>
  );
}

function AlertButton({ t, a }) {
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState('');
  const [done, setDone] = useState('');
  const save = () => {
    const target = num(val);
    if (!(target > 0)) return;
    const dir = target >= a.price ? 'above' : 'below';
    addPriceAlert(a.symbol, target, dir, a.name);
    setDone(`Alert set: ${a.symbol} ${dir} ${px(target)}`);
    setOpen(false); setVal('');
  };
  return (
    <span style={{ position: 'relative' }}>
      <button type="button" style={ghost(t)} aria-expanded={open} onClick={() => { setOpen(!open); setDone(''); }}>Price alert</button>
      {done && <span style={{ marginLeft: 8, fontSize: 13, color: t.mute }}>{done}</span>}
      {open && (
        <span style={{ position: 'absolute', top: 38, left: 0, zIndex: 20, background: t.surface, border: `1px solid ${t.line}`, borderRadius: 6,
                       padding: 12, display: 'flex', gap: 8, alignItems: 'flex-end', boxShadow: '0 6px 20px rgba(0,0,0,0.12)' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: t.mute }}>
            Tell me when {a.symbol} reaches
            <input autoFocus value={val} onChange={(e) => setVal(e.target.value)} placeholder={px(a.price)} inputMode="decimal"
                   onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setOpen(false); }}
                   style={{ ...field(t), width: 140, font: `14px ${MONO}`, padding: 7 }} />
          </label>
          <button type="button" onClick={save} style={{ ...ghost(t), background: t.btnBg, color: t.btnFg, border: 0 }}>Set</button>
        </span>
      )}
    </span>
  );
}

// ---- chart --------------------------------------------------------------------

function niceStep(span) {
  const raw = span / 3;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

function PriceChart({ t, phone, a, prevClose }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [range, setRange] = useState('1D');
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let alive = true;
    setData(null); setErr(null);
    const load = () => get(`/api/charts/${encodeURIComponent(a.symbol)}?timeframe=${range}`).then(({ data: d, error }) => {
      if (!alive) return;
      if (d) setData(d); else setErr(error?.message || 'could not load the chart');
    });
    load();
    const id = setInterval(load, range === '1D' ? 60000 : 300000);
    return () => { alive = false; clearInterval(id); };
  }, [a.symbol, range]);

  const pts = useMemo(() => {
    const rows = (data?.ohlcv || []).map((r) => ({ t: r.timestamp ?? Date.parse(r.time), v: Number(r.close) })).filter((r) => Number.isFinite(r.v));
    // Ends on the live price - but not for a stock while its market is shut,
    // which drew a flat line from the close out to "now".
    const closed = a.type === 'stock' && a.is_stale;
    if (rows.length && Number.isFinite(a.price) && !closed) rows.push({ t: Date.now(), v: a.price });
    return rows;
  }, [data, a.price, a.type, a.is_stale]);
  // Stocks are spaced by trading time (one step per candle), so nights and
  // weekends are not drawn as long straight lines across the chart.
  const byIndex = a.type === 'stock';

  const base = range === '1D' && prevClose != null ? prevClose : pts[0]?.v;
  const baseLabel = range === '1D' && prevClose != null
    ? (a.type === 'stock' ? `Dashed line: last close, ${px(prevClose)}` : `Dashed line: price 24 h ago, ${px(prevClose)}`)
    : pts.length ? `Dashed line: where this range began, ${px(pts[0].v)}` : '';

  const rangeButtons = (
    <div role="group" aria-label="Range" style={{ marginLeft: 'auto', display: 'flex', gap: 2, fontFamily: MONO, fontSize: 12 }}>
      {RANGES.map((r) => (
        <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
                style={{ background: range === r ? t.btnBg : 'none', color: range === r ? t.btnFg : t.mute, border: 0, borderRadius: 3,
                         padding: '4px 10px', font: 'inherit', minHeight: 30, cursor: 'pointer' }}>{r}</button>
      ))}
    </div>
  );
  const head = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, borderTop: `1px solid ${t.line}`, paddingTop: 10, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 13, color: t.mute }}>{baseLabel}</span>
      {rangeButtons}
      <Link to={`/chart/${a.symbol}`} style={{ fontSize: 13, color: t.ink }}>Advanced chart</Link>
    </div>
  );

  const boxH = phone ? 220 : 340;
  if (!pts.length || pts.length < 2) {
    return (
      <>
        {head}
        <div style={{ height: boxH, display: 'grid', placeItems: 'center', color: err ? t.loss : t.mute, fontSize: 14 }}>
          {err ? `Chart unavailable: ${err}` : data ? 'Not enough price history for this range yet.' : 'Loading chart'}
        </div>
      </>
    );
  }

  const W = 800, H = 300, PAD = 10;
  const vals = pts.map((p) => p.v);
  let lo = Math.min(...vals, base), hi = Math.max(...vals, base);
  const span0 = hi - lo || Math.max(1e-9, hi * 0.01);
  lo -= span0 * 0.08; hi += span0 * 0.08;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const xt = (tm) => ((tm - t0) / Math.max(1, t1 - t0)) * W;
  const xi = (i) => (i / Math.max(1, pts.length - 1)) * W;
  const y = (v) => PAD + ((hi - v) / (hi - lo)) * (H - 2 * PAD);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${(byIndex ? xi(i) : xt(p.t)).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const by = y(base);
  const area = `${d} L${W},${by.toFixed(1)} L0,${by.toFixed(1)} Z`;
  const pxY = (v) => (y(v) * boxH) / H;
  const step = niceStep(hi - lo);
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  const nowY = pxY(a.price);
  const fmtT = (ms) => (range === '1D'
    ? new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric' })
    : new Date(ms).toLocaleDateString('en-US', range === '1Y' ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' }));
  const nX = phone ? 4 : 7;
  const xs = Array.from({ length: nX }, (_, i) => (byIndex
    ? pts[Math.round(((pts.length - 1) * i) / (nX - 1))].t   // labels follow the candles when spaced by trading time
    : t0 + ((t1 - t0) * i) / (nX - 1)));
  const label = `${a.symbol} over ${range}: low ${px(Math.min(...vals))}, high ${px(Math.max(...vals))}, now ${px(a.price)}`;

  return (
    <>
      {head}
      <div style={{ display: 'flex', gap: 10, paddingTop: 12 }}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} style={{ flex: 1, height: boxH, minWidth: 0, display: 'block' }}>
          <defs>
            <clipPath id={`${uid}u`}><rect x="0" y="0" width={W} height={by} /></clipPath>
            <clipPath id={`${uid}d`}><rect x="0" y={by} width={W} height={H - by + 1} /></clipPath>
          </defs>
          <g stroke={t.rule} strokeWidth="1">{ticks.map((v) => <line key={v} x1="0" x2={W} y1={y(v)} y2={y(v)} vectorEffect="non-scaling-stroke" />)}</g>
          <path clipPath={`url(#${uid}d)`} fill={t.loss} fillOpacity="0.09" d={area} />
          <path clipPath={`url(#${uid}u)`} fill={t.gain} fillOpacity="0.12" d={area} />
          <line x1="0" x2={W} y1={by} y2={by} stroke={t.mute} strokeWidth="1" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
          <path clipPath={`url(#${uid}d)`} fill="none" stroke={t.loss} strokeWidth="1.8" d={d} vectorEffect="non-scaling-stroke" />
          <path clipPath={`url(#${uid}u)`} fill="none" stroke={t.gain} strokeWidth="1.8" d={d} vectorEffect="non-scaling-stroke" />
        </svg>
        <div style={{ width: 64, position: 'relative', height: boxH, fontFamily: MONO, fontSize: 11, color: t.mute }} aria-hidden>
          {ticks.filter((v) => Math.abs(pxY(v) - nowY) > 14).map((v) => (
            <span key={v} style={{ position: 'absolute', top: pxY(v) - 7 }}>{money(v, v < 10 ? 2 : 0)}</span>
          ))}
          <span style={{ position: 'absolute', top: nowY - 8, color: t.btnFg, background: t.ink, padding: '1px 4px', borderRadius: 2 }}>
            {money(a.price, a.price < 10 ? 2 : 0)}
          </span>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: MONO, fontSize: 11, color: t.mute, padding: '6px 74px 0 0' }} aria-hidden>
        {xs.map((ms, i) => <span key={i}>{fmtT(ms)}</span>)}
      </div>
    </>
  );
}

// ---- order ticket ---------------------------------------------------------------

function Ticket({ t, a, wallet, holding }) {
  const [side, setSide] = useState('buy');
  const [otype, setOtype] = useState('market');
  const [trig, setTrig] = useState('');
  const [amount, setAmount] = useState('');
  const [exits, setExits] = useState(false);
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);           // { ok, text }
  const [rules, setRules] = useState(() => getActiveOrdersForSymbol(a.symbol));

  useEffect(() => { setReview(false); setMsg(null); setTrig(''); setAmount(''); setSl(''); setTp(''); setRules(getActiveOrdersForSymbol(a.symbol)); }, [a.symbol]);
  useEffect(() => { setReview(false); }, [side, otype, trig, amount, exits, sl, tp]);
  useEffect(() => { if (side === 'sell') setExits(false); }, [side]);

  const q = num(amount);
  const refPx = otype === 'market' ? a.price : num(trig);
  const gross = q > 0 && refPx > 0 ? q * refPx : null;
  const fee = gross == null ? null : gross * FEE;
  const total = gross == null ? null : side === 'buy' ? gross + fee : gross - fee;
  const cash = wallet?.cash;
  const held = holding?.quantity || 0;
  const cashAfter = total == null || cash == null ? null : side === 'buy' ? cash - total : cash + total;

  const problem =
    !(q > 0) ? 'Enter an amount.'
      : otype !== 'market' && !(num(trig) > 0) ? `Enter a ${otype} price.`
        : side === 'buy' && cashAfter != null && cashAfter < 0 ? `Not enough cash: you have $${px(cash)}.`
          : side === 'sell' && q > held + 1e-9 ? `You hold ${qty(held)} ${a.symbol}.`
            : exits && sl && !(num(sl) > 0 && num(sl) < a.price) ? 'Stop loss must be below the current price.'
              : exits && tp && !(num(tp) > a.price) ? 'Take profit must be above the current price.'
                : null;

  const typeHelp = otype === 'limit'
    ? (side === 'buy' ? 'Fills now at the market price if it is at or below this price.' : 'Fills now at the market price if it is at or above this price.')
    : otype === 'stop'
      ? (side === 'buy' ? 'Fills now at the market price if it has risen to this price.' : 'Fills now at the market price if it has fallen to this price.')
      : null;

  const place = async () => {
    setBusy(true); setMsg(null);
    const opts = otype === 'market' ? { kind: 'market' } : { kind: otype, triggerPrice: num(trig) };
    let r;
    try {
      r = side === 'buy' ? await buyAsset(a.symbol, a.name, q, null, opts) : await sellAsset(a.symbol, a.name, q, null, opts);
    } catch { r = { success: false, error: 'Could not reach the server - nothing was placed.' }; }
    setBusy(false); setReview(false);
    if (!r.success) { setMsg({ ok: false, text: r.error || 'The server refused the order.' }); return; }
    const o = r.order;
    const parts = [`${side === 'buy' ? 'Bought' : 'Sold'} ${qty(o.quantity)} ${a.symbol} at $${px(o.price)} - $${px(o.total)} ${side === 'buy' ? 'including' : 'after'} $${px(o.fee)} fee.`];
    if (side === 'buy' && exits) {
      if (num(sl) > 0) { addStopLoss(a.symbol, a.name, o.quantity, num(sl)); parts.push(`Stop loss at $${px(num(sl))}.`); }
      if (num(tp) > 0) { addTakeProfit(a.symbol, a.name, o.quantity, num(tp)); parts.push(`Take profit at $${px(num(tp))}.`); }
      setRules(getActiveOrdersForSymbol(a.symbol));
    }
    if (side === 'sell' && r.transaction?.pnl != null) parts.push(`Realized ${r.transaction.pnl >= 0 ? '+' : '-'}$${px(Math.abs(r.transaction.pnl))}.`);
    setMsg({ ok: true, text: parts.join(' ') });
    setAmount(''); setTrig(''); setSl(''); setTp(''); setExits(false);
  };

  const sideBtn = (k, label) => (
    <button type="button" onClick={() => setSide(k)} aria-pressed={side === k}
            style={{ background: side === k ? t.btnBg : 'transparent', color: side === k ? t.btnFg : t.ink, border: 0, padding: 10,
                     font: 'inherit', fontWeight: 600, minHeight: 44, cursor: 'pointer' }}>{label}</button>
  );
  const row = (k, v) => (
    <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: t.mute }}>{k}</span><span>{v}</span></div>
  );
  const lab = { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: t.mute };

  return (
    <section aria-label="Order" style={{ flex: '1 1 300px', minWidth: 0, background: t.surface, border: `1px solid ${t.line}`, borderRadius: 6, padding: 16,
                                         display: 'flex', flexDirection: 'column', gap: 14, alignSelf: 'flex-start', boxSizing: 'border-box' }}>
      <div role="group" aria-label="Side" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', border: `1px solid ${t.ink}`, borderRadius: 4, overflow: 'hidden' }}>
        {sideBtn('buy', 'Buy')}{sideBtn('sell', 'Sell')}
      </div>
      <div>
        <div style={{ fontSize: 12, color: t.mute, marginBottom: 5 }}>Order type</div>
        <div role="group" aria-label="Order type" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }}>
          {[['market', 'Market'], ['limit', 'Limit'], ['stop', 'Stop']].map(([k, label]) => (
            <button key={k} type="button" onClick={() => setOtype(k)} aria-pressed={otype === k}
                    style={{ background: otype === k ? t.chip : 'transparent', color: otype === k ? t.ink : t.mute, border: `1px solid ${otype === k ? t.ink : t.line}`,
                             borderRadius: 4, padding: 8, font: `500 13px ${SANS}`, minHeight: 38, cursor: 'pointer' }}>{label}</button>
          ))}
        </div>
      </div>
      {otype !== 'market' && (
        <label style={lab}>
          {otype === 'limit' ? 'Limit price' : 'Stop price'}
          <input value={trig} onChange={(e) => setTrig(e.target.value)} placeholder={px(a.price)} inputMode="decimal" style={field(t)} />
          <span style={{ fontSize: 12 }}>{typeHelp} Orders do not wait on the book yet: if the price is not there now, it is not placed.</span>
        </label>
      )}
      <label style={lab}>
        <span style={{ display: 'flex' }}>
          Amount ({a.symbol})
          {side === 'sell' && held > 0 && (
            <button type="button" onClick={() => setAmount(String(held))} style={{ ...linkBtn(t), marginLeft: 'auto', fontSize: 12 }}>Sell all {qty(held)}</button>
          )}
        </span>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" inputMode="decimal" style={field(t)} />
      </label>
      <div style={{ fontFamily: MONO, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {row(otype === 'market' ? 'Price (live)' : `${otype === 'limit' ? 'Limit' : 'Stop'} price`, refPx > 0 ? px(refPx) : DASH)}
        {row('Fee 0.1%', fee == null ? DASH : `$${px(fee)}`)}
        {row(side === 'buy' ? 'Total' : 'You receive', total == null ? DASH : `$${px(total)}`)}
        {row('Cash after', cashAfter == null ? (cash == null ? DASH : `$${px(cash)}`) : `$${px(cashAfter)}`)}
      </div>
      {side === 'buy' && (
        <button type="button" onClick={() => setExits(!exits)} aria-expanded={exits}
                style={{ ...linkBtn(t), font: `13px ${SANS}`, textAlign: 'left', padding: '4px 0' }}>
          {exits ? 'Hide stop loss / take profit' : 'Add stop loss / take profit'}
        </button>
      )}
      {exits && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
          <label style={lab}>Stop loss<input value={sl} onChange={(e) => setSl(e.target.value)} placeholder="below price" inputMode="decimal" style={{ ...field(t), font: `14px ${MONO}`, padding: 8 }} /></label>
          <label style={lab}>Take profit<input value={tp} onChange={(e) => setTp(e.target.value)} placeholder="above price" inputMode="decimal" style={{ ...field(t), font: `14px ${MONO}`, padding: 8 }} /></label>
          <span style={{ gridColumn: '1 / -1', fontSize: 12, color: t.mute }}>Checked every 30 s while Plutus is open; the server sells only if its own price has reached the level.</span>
        </div>
      )}

      {review && !problem ? (
        <div style={{ border: `1px solid ${t.ink}`, borderRadius: 4, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 14 }}>
            {side === 'buy' ? 'Buy' : 'Sell'} <strong>{qty(q)} {a.symbol}</strong>{' '}
            {otype === 'market' ? 'at the market price' : `if the price is ${(otype === 'limit') === (side === 'buy') ? 'at or below' : 'at or above'} $${px(num(trig))}`}
            {' '}- about <strong>${px(total)}</strong>. The server sets the final price and fee.
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={place} disabled={busy}
                    style={{ flex: 1, background: t.btnBg, color: t.btnFg, border: 0, borderRadius: 4, padding: 12, font: 'inherit', fontWeight: 600, minHeight: 46, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
              {busy ? 'Placing' : `Confirm ${side}`}
            </button>
            <button type="button" onClick={() => setReview(false)} style={{ ...ghost(t), minHeight: 46 }}>Edit</button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => { setMsg(null); if (!problem) setReview(true); else setMsg({ ok: false, text: problem }); }}
                style={{ background: t.btnBg, color: t.btnFg, border: 0, borderRadius: 4, padding: 12, font: 'inherit', fontWeight: 600, minHeight: 46, cursor: 'pointer' }}>
          {side === 'buy' ? 'Review buy' : 'Review sell'}
        </button>
      )}
      {msg && <p role="status" style={{ margin: 0, fontSize: 13, color: msg.ok ? t.ink : t.loss }}>{msg.text}</p>}

      {rules.length > 0 && (
        <div style={{ borderTop: `1px solid ${t.rule}`, paddingTop: 10, fontSize: 13 }}>
          <div style={{ color: t.mute, marginBottom: 6 }}>Your exit rules on {a.symbol}</div>
          {rules.map((r) => (
            <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '3px 0' }}>
              <span style={{ flex: 1 }}>{r.type === 'STOP_LOSS' ? 'Stop loss' : 'Take profit'} at <span style={{ fontFamily: MONO }}>${px(r.stopPrice ?? r.targetPrice)}</span>, {qty(r.quantity)}</span>
              <button type="button" onClick={() => { removeAutoOrder(r.id); setRules(getActiveOrdersForSymbol(a.symbol)); }} style={{ ...linkBtn(t), fontSize: 12 }}>Remove</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---- lower sections ----------------------------------------------------------------

function Watchlist({ t, assets, watch, sym, onPick }) {
  const rows = assets.filter((x) => watch.has(x.symbol));
  return (
    <section style={{ flex: '1 1 300px', minWidth: 0 }}>
      <h2 style={h2}>Watchlist</h2>
      <div style={{ fontFamily: MONO, fontSize: 13, marginTop: 8 }}>
        {rows.length === 0 && <p style={{ color: t.mute, fontFamily: SANS, borderTop: `1px solid ${t.rule}`, paddingTop: 10, margin: 0 }}>Star an asset to keep it here.</p>}
        {rows.map((w) => (
          <button key={w.symbol} type="button" onClick={() => onPick(w.symbol)}
                  style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', width: '100%', padding: '9px 0', border: 0, borderTop: `1px solid ${t.rule}`,
                           background: 'none', color: t.ink, font: 'inherit', fontWeight: w.symbol === sym ? 600 : 400, cursor: 'pointer', textAlign: 'left' }}>
            <span>{w.symbol}</span>
            <span style={{ textAlign: 'right' }}>{px(w.price)}</span>
            <span style={{ textAlign: 'right', color: tone(w.change_24h_percent, t) }}>{w.change_24h_percent == null ? DASH : `${arrow(w.change_24h_percent)}${Math.abs(w.change_24h_percent).toFixed(2)}%`}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Fills({ t, sym }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => get(`/api/tape?symbol=${encodeURIComponent(sym)}`).then(({ data }) => { if (alive) setRows(data || []); });
    setRows(null); load();
    const id = setInterval(load, 20000);
    return () => { alive = false; clearInterval(id); };
  }, [sym]);
  const cell = { textAlign: 'right' };
  return (
    <section style={{ flex: '2 1 480px', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <h2 style={h2}>Recent fills</h2><span style={{ fontSize: 13, color: t.mute }}>{sym}, all traders</span>
      </div>
      <div style={{ fontFamily: MONO, fontSize: 13, marginTop: 8 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', padding: '9px 0', color: t.mute, fontSize: 12, fontFamily: SANS }}>
          <span>Side</span><span style={cell}>Price</span><span style={cell}>Amount</span><span style={cell}>Time</span>
        </div>
        {rows === null && <p style={{ color: t.mute, fontFamily: SANS, margin: 0 }}>Loading</p>}
        {rows && rows.length === 0 && <p style={{ color: t.mute, fontFamily: SANS, margin: 0, borderTop: `1px solid ${t.rule}`, paddingTop: 10 }}>No fills on {sym} yet.</p>}
        {(rows || []).slice(0, 8).map((f, i) => {
          const d = new Date(f.created_at);
          const today = d.toDateString() === new Date().toDateString();
          return (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', padding: '9px 0', borderTop: `1px solid ${t.rule}` }}>
              <span style={{ fontWeight: f.side === 'buy' ? 600 : 400 }}>{f.side === 'buy' ? 'Buy' : f.side === 'sell' ? 'Sell' : DASH}</span>
              <span style={cell}>{px(Number(f.price))}</span>
              <span style={cell}>{qty(Number(f.amount))}</span>
              <span style={{ ...cell, color: t.mute }}>{today ? d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
                : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Yours({ t, a, holding }) {
  const r = (k, v, color) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '9px 0', borderTop: `1px solid ${t.rule}` }}>
      <span style={{ color: t.mute, fontFamily: SANS }}>{k}</span><span style={{ color: color || t.ink }}>{v}</span>
    </div>
  );
  return (
    <section style={{ flex: '1 1 260px', minWidth: 0 }}>
      <h2 style={h2}>Your {a.symbol}</h2>
      <div style={{ fontFamily: MONO, fontSize: 13, marginTop: 8 }}>
        {!holding ? (
          <p style={{ color: t.mute, fontFamily: SANS, borderTop: `1px solid ${t.rule}`, paddingTop: 10, margin: 0 }}>You don't hold {a.symbol}.</p>
        ) : (
          <>
            {r('Holding', qty(holding.quantity))}
            {r('Avg cost incl. fee', px(holding.avgPrice))}
            {r('Value', `$${px(holding.quantity * a.price)}`)}
            {r('Unrealized', `${arrow(holding.pnl)}$${px(Math.abs(holding.pnl))} (${Math.abs(holding.pnlPercent || 0).toFixed(2)}%)`, tone(holding.pnl, t))}
          </>
        )}
      </div>
    </section>
  );
}
