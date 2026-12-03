import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { refreshWallet } from '@/services/walletService';
import useBackgroundChecks from '@/v3/useBackgroundChecks';

// Order history (/history), v3.

const DASH = '—', UP = '▲', DOWN = '▼';
const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const usd = (v) => (v == null ? DASH : `$${money(Math.abs(v))}`);
const signed = (v) => (v == null ? DASH : `${v > 0 ? UP : v < 0 ? DOWN : ''} $${money(Math.abs(v))}`);
const qtyFmt = (q) => Number(q).toLocaleString('en-US', { maximumFractionDigits: q >= 100 ? 2 : 6 });
const KIND = { market: 'Market', limit: 'Limit', stop: 'Stop', auto_stop: 'Stop loss', auto_take: 'Take profit' };
const PAGE = 50;

export default function HistoryPage() {
  useBackgroundChecks();
  return <V3Frame title="Order history">{({ t, narrow }) => <History t={t} phone={narrow} />}</V3Frame>;
}

function History({ t, phone }) {
  const [txs, setTxs] = useState(null);
  const [err, setErr] = useState(null);
  const [side, setSide] = useState('all');          // all | buy | sell | win | loss
  const [sym, setSym] = useState('');
  const [days, setDays] = useState('all');          // all | 7 | 30 | 90
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    refreshWallet().then((w) => { if (w?.loaded) setTxs(w.transactions); else setErr('Could not load your orders.'); })
      .catch(() => setErr('Could not reach the server.'));
  }, []);
  useEffect(() => setShown(PAGE), [side, sym, days]);

  const symbols = useMemo(() => [...new Set((txs || []).map((x) => x.symbol))].sort(), [txs]);
  const rows = useMemo(() => (txs || []).filter((x) => {
    if (sym && x.symbol !== sym) return false;
    if (days !== 'all' && Date.now() - new Date(x.timestamp) > Number(days) * 864e5) return false;
    if (side === 'buy') return x.type === 'BUY';
    if (side === 'sell') return x.type === 'SELL';
    if (side === 'win') return x.type === 'SELL' && x.pnl > 0;
    if (side === 'loss') return x.type === 'SELL' && x.pnl < 0;
    return true;
  }), [txs, side, sym, days]);

  const sells = rows.filter((x) => x.type === 'SELL');
  const realized = sells.reduce((s, x) => s + (x.pnl || 0), 0);
  const fees = rows.reduce((s, x) => s + (x.fee || 0), 0);
  const wins = sells.filter((x) => x.pnl > 0).length;

  const csv = () => {
    const head = ['time', 'side', 'symbol', 'order_type', 'quantity', 'price', 'value', 'fee', 'realized_pnl'];
    const lines = rows.map((x) => [x.timestamp, x.type, x.symbol, x.kind, x.quantity, x.price, x.total.toFixed(2), x.fee.toFixed(2), x.pnl == null ? '' : x.pnl.toFixed(2)].join(','));
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `plutus-orders-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const pill = (on) => ({ background: on ? t.btnBg : 'transparent', color: on ? t.btnFg : t.mute, border: 0, borderRadius: 3, padding: '5px 11px', font: `13px ${SANS}`, minHeight: 32, cursor: 'pointer' });
  const sel = { border: `1px solid ${t.line}`, borderRadius: 4, padding: '6px 10px', font: `13px ${MONO}`, background: t.surface, color: t.ink };
  const th = (label, left) => <th style={{ textAlign: left ? 'left' : 'right', fontWeight: 500, fontSize: 12, color: t.mute, padding: '10px 12px 10px 0', borderBottom: `1px solid ${t.ink}`, whiteSpace: 'nowrap' }}>{label}</th>;
  const td = { padding: '11px 12px 11px 0', borderBottom: `1px solid ${t.rule}`, textAlign: 'right', fontFamily: MONO, whiteSpace: 'nowrap' };
  const stat = (k, v, color) => <div><div style={{ fontSize: 12, color: t.mute }}>{k}</div><div style={{ fontFamily: MONO, fontSize: 18, color: color || t.ink }}>{v}</div></div>;

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 56 }}>
      <section style={{ display: 'flex', alignItems: 'flex-end', gap: 28, padding: phone ? '18px 0 14px' : '28px 0 18px', borderBottom: `2px solid ${t.ink}`, flexWrap: 'wrap' }}>
        <div>
          <Link to="/dashboard" style={{ fontSize: 13, color: t.mute }}>{'←'} Portfolio</Link>
          <h1 style={{ margin: '4px 0 0', fontFamily: COND, fontWeight: 700, fontSize: phone ? 36 : 48, lineHeight: 1 }}>Order history</h1>
        </div>
        {txs && (
          <div style={{ display: 'flex', gap: phone ? 18 : 36, marginLeft: phone ? 0 : 'auto', flexWrap: 'wrap' }}>
            {stat('Orders shown', String(rows.length))}
            {stat('Realised P&L', signed(realized), tone(realized, t))}
            {stat('Sells in profit', sells.length ? `${wins} of ${sells.length}` : DASH)}
            {stat('Fees paid', usd(fees))}
          </div>
        )}
      </section>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '14px 0', flexWrap: 'wrap' }}>
        <div role="group" aria-label="Which orders" style={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
          {[['all', 'All'], ['buy', 'Buys'], ['sell', 'Sells'], ['win', 'Profitable sells'], ['loss', 'Losing sells']].map(([k, l]) => (
            <button key={k} type="button" aria-pressed={side === k} onClick={() => setSide(k)} style={pill(side === k)}>{l}</button>
          ))}
        </div>
        <select aria-label="Asset" value={sym} onChange={(e) => setSym(e.target.value)} style={sel}>
          <option value="">Any asset</option>{symbols.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select aria-label="Period" value={days} onChange={(e) => setDays(e.target.value)} style={sel}>
          <option value="all">All time</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option>
        </select>
        <button type="button" onClick={csv} disabled={!rows.length}
                style={{ marginLeft: phone ? 0 : 'auto', background: 'transparent', color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4, padding: '7px 14px', font: `13px ${SANS}`, cursor: 'pointer', opacity: rows.length ? 1 : 0.5 }}>Download CSV</button>
      </div>

      {err && <p style={{ color: t.loss }}>{err}</p>}
      {!txs && !err && <p style={{ color: t.mute }}>Loading your orders</p>}
      {txs && rows.length === 0 && <p style={{ color: t.mute, padding: '18px 0' }}>{txs.length ? 'No orders match these filters.' : <>No orders yet. <Link to="/trade" style={{ color: t.ink }}>Make your first trade</Link>.</>}</p>}

      {rows.length > 0 && (phone ? (
        rows.slice(0, shown).map((x) => (
          <div key={x.id} style={{ padding: '12px 0', borderTop: `1px solid ${t.rule}` }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
              <span style={{ fontWeight: 600 }}>{x.type === 'BUY' ? 'Bought' : 'Sold'} {qtyFmt(x.quantity)} {x.symbol}</span>
              <span style={{ marginLeft: 'auto', fontFamily: MONO, color: x.pnl == null ? t.ink : tone(x.pnl, t) }}>{x.pnl == null ? usd(x.total + x.fee) : signed(x.pnl)}</span>
            </div>
            <div style={{ fontSize: 12, color: t.mute, marginTop: 2 }}>{new Date(x.timestamp).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} {'·'} at {money(x.price, x.price < 1 ? 4 : 2)} {'·'} {KIND[x.kind] || x.kind}</div>
          </div>
        ))
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead><tr>{th('Time', true)}{th('Side', true)}{th('Asset', true)}{th('Type', true)}{th('Quantity')}{th('Price')}{th('Value')}{th('Fee')}{th('Realised P&L')}</tr></thead>
            <tbody>
              {rows.slice(0, shown).map((x) => (
                <tr key={x.id}>
                  <td style={{ ...td, textAlign: 'left', fontFamily: SANS }}>{new Date(x.timestamp).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                  <td style={{ ...td, textAlign: 'left', fontFamily: SANS }}>{x.type === 'BUY' ? 'Buy' : 'Sell'}</td>
                  <td style={{ ...td, textAlign: 'left', fontFamily: SANS }}><Link to={`/trade?symbol=${x.symbol}`} style={{ color: t.ink, fontWeight: 600, textDecoration: 'none' }}>{x.symbol}</Link></td>
                  <td style={{ ...td, textAlign: 'left', fontFamily: SANS, color: t.mute }}>{KIND[x.kind] || x.kind}</td>
                  <td style={td}>{qtyFmt(x.quantity)}</td>
                  <td style={td}>{money(x.price, x.price < 1 ? 4 : 2)}</td>
                  <td style={td}>{usd(x.total)}</td>
                  <td style={{ ...td, color: t.mute }}>{usd(x.fee)}</td>
                  <td style={{ ...td, color: x.pnl == null ? t.mute : tone(x.pnl, t) }}>{x.pnl == null ? DASH : `${signed(x.pnl)} (${Math.abs(x.pnlPercent).toFixed(1)}%)`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {rows.length > shown && <button type="button" onClick={() => setShown(shown + PAGE)} style={{ marginTop: 14, background: 'transparent', color: t.ink, border: `1px solid ${t.line}`, borderRadius: 4, padding: '8px 14px', font: `13px ${SANS}`, cursor: 'pointer' }}>Show {Math.min(PAGE, rows.length - shown)} more</button>}
      <p style={{ fontSize: 12, color: t.mute, marginTop: 14 }}>Realised P&L is measured against your average cost at the time of each sell, fees included. Competition trades are on each competition's page.</p>
    </div>
  );
}
