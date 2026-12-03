import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, MONO, SANS, money } from '@/v3/theme';
import { get } from '@/v3/api';

// Welcome (v3 board "V3Welcome"): the signed-out front page at "/", and the guest view of
// /markets.

const UP = '▲', DOWN = '▼';
const tone = (v, t) => (v > 1e-9 ? t.gain : v < -1e-9 ? t.loss : t.mute);
const pct = (v) => (v == null ? '—' : `${v > 0 ? UP : v < 0 ? DOWN : ''} ${Math.abs(Number(v)).toFixed(2)}%`);
function span(ms) {
  if (ms <= 0) return 'now';
  const h = Math.floor(ms / 36e5), m = Math.floor((ms % 36e5) / 6e4), s = Math.floor((ms % 6e4) / 1e3);
  return h > 0 ? `${h}h ${m}m` : `${m}:${String(s).padStart(2, '0')}`;
}

export default function WelcomePage({ markets = false }) {
  return <V3Frame title={markets ? 'Markets' : 'Trade real prices with paper money'}>{({ t, narrow }) => <Welcome t={t} phone={narrow} markets={markets} />}</V3Frame>;
}

function useNow(ms) {
  const [n, setN] = useState(Date.now());
  useEffect(() => { const x = setInterval(() => setN(Date.now()), ms); return () => clearInterval(x); }, [ms]);
  return n;
}

function Welcome({ t, phone, markets }) {
  const [assets, setAssets] = useState(null);
  const [season, setSeason] = useState(null);     // { name, leader, ret }
  const [sprint, setSprint] = useState(null);
  const [filter, setFilter] = useState('all');
  const now = useNow(1000);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const { data } = await get('/api/markets');
      if (alive && data) setAssets((data.assets || data).filter((a) => a.symbol));
    };
    load();
    const x = setInterval(load, 30000);
    (async () => {
      const { data: comps } = await get('/api/competitions');
      if (!alive || !comps) return;
      // The sprint being played now and its leader (the monthly season was switched off 2026-10-24).
      const s = comps.find((c) => c.series === 'sprint-15m' && c.status === 'RUNNING');
      if (s) {
        const { data: lb } = await get(`/api/competitions/${s.id}/leaderboard`);
        if (alive) setSeason({ name: s.name, id: s.id, leader: lb?.[0] || null, entrants: s.entrants });
      }
      const next = comps.filter((c) => c.series === 'sprint-15m' && c.status === 'OPEN' && new Date(c.starts_at) > Date.now() + 30e3)
        .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at))[0];
      if (alive) setSprint(next || null);
    })();
    return () => { alive = false; clearInterval(x); };
  }, []);

  const rows = (assets || []).filter((a) => filter === 'all' || a.type === filter)
    .sort((a, b) => Number(b.market_cap_usd || 0) - Number(a.market_cap_usd || 0));
  const btn = { padding: '14px 22px', textDecoration: 'none', fontWeight: 600, borderRadius: 4, display: 'inline-block' };
  const pill = (on) => ({ background: on ? t.btnBg : 'transparent', color: on ? t.btnFg : t.mute, border: 0, borderRadius: 3, padding: '5px 11px', font: `13px ${SANS}`, minHeight: 32, cursor: 'pointer' });

  return (
    <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: phone ? 96 : 56 }}>
      {!markets && (
        <section style={{ display: 'flex', gap: 56, padding: phone ? '28px 0 24px' : '48px 0 36px', flexWrap: 'wrap', alignItems: 'flex-end', borderBottom: `2px solid ${t.ink}` }}>
          <div style={{ flex: '1 1 520px' }}>
            <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: phone ? 44 : 76, lineHeight: 0.95, maxWidth: 760 }}>Trade real prices with paper money.</h1>
            <p style={{ margin: '16px 0 0', fontSize: phone ? 16 : 18, maxWidth: 560, lineHeight: 1.5 }}>
              Start with $100,000. Race a 15-minute sprint, duel a friend, and see every trade you make on your own equity curve.</p>
            <div style={{ display: 'flex', gap: 10, marginTop: 22, flexWrap: 'wrap' }}>
              <Link to="/signup" style={{ ...btn, background: t.btnBg, color: t.btnFg }}>Create a free account</Link>
              <a href="#markets" style={{ ...btn, border: `1px solid ${t.ink}`, color: t.ink }}>See markets</a>
            </div>
          </div>
          <div style={{ flex: '0 1 340px', minWidth: 0 }}>
            {season?.leader ? (
              <>
                <div style={{ fontSize: 14, color: t.mute }}>Leading {season.name} right now</div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginTop: 4, flexWrap: 'wrap' }}>
                  <span style={{ fontFamily: COND, fontWeight: 700, fontSize: 44, lineHeight: 1.1 }}>{season.leader.username}</span>
                  <span style={{ fontFamily: MONO, fontSize: 17, color: tone(Number(season.leader.return_pct), t) }}>{pct(season.leader.return_pct)}</span>
                </div>
              </>
            ) : season ? (
              <><div style={{ fontSize: 14, color: t.mute }}>{season.name}</div>
                <div style={{ fontFamily: COND, fontWeight: 700, fontSize: 34, lineHeight: 1.1, marginTop: 4 }}>No trades yet. It could be you.</div></>
            ) : null}
            {sprint && (
              <div style={{ fontSize: 14, color: t.mute, marginTop: 6 }}>
                Next sprint starts in <span style={{ fontFamily: MONO, color: t.ink }}>{span(new Date(sprint.starts_at) - now)}</span>. {sprint.entrants} joined.
              </div>
            )}
          </div>
        </section>
      )}
      <section id="markets" style={{ padding: '28px 0 0', scrollMarginTop: 20 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, flexWrap: 'wrap' }}>
          {markets
            ? <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: phone ? 34 : 44 }}>Markets</h1>
            : <h2 style={{ margin: 0, fontFamily: COND, fontWeight: 600, fontSize: 22, letterSpacing: '0.01em' }}>Markets now</h2>}
          <div role="group" aria-label="Which assets" style={{ display: 'flex', gap: 2 }}>
            {[['all', 'All'], ['crypto', 'Crypto'], ['stock', 'Stocks']].map(([k, l]) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} style={pill(filter === k)}>{l}</button>
            ))}
          </div>
          <span style={{ marginLeft: phone ? 0 : 'auto', fontSize: 13, color: t.mute }}>Sign in to trade, watch and set alerts</span>
        </div>
        <div style={{ fontSize: 15, marginTop: 8 }}>
          {assets == null && <p style={{ color: t.mute }}>Loading prices</p>}
          {rows.map((r) => (
            <div key={r.symbol} style={{ display: 'grid', gridTemplateColumns: phone ? 'minmax(0, 1.4fr) minmax(0, 1fr) auto' : 'minmax(0, 2fr) repeat(2, minmax(0, 1fr)) auto',
                                         gap: 12, alignItems: 'center', padding: '12px 0', borderTop: `1px solid ${t.rule}` }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><span style={{ fontWeight: 600 }}>{r.symbol}</span> <span style={{ color: t.mute }}>{r.name}</span></span>
              <span style={{ fontFamily: MONO, textAlign: 'right' }}>
                {money(r.price, Number(r.price) < 1 ? 4 : 2)}
                {phone && <span style={{ display: 'block', fontSize: 12, color: tone(Number(r.change_24h_percent), t) }}>{pct(r.change_24h_percent)}</span>}
              </span>
              {!phone && <span style={{ fontFamily: MONO, textAlign: 'right', color: tone(Number(r.change_24h_percent), t) }}>{pct(r.change_24h_percent)}</span>}
              <Link to="/signin" state={{ from: `/trade?symbol=${r.symbol}` }}
                    style={{ border: `1px solid ${t.line}`, borderRadius: 4, padding: '7px 14px', textDecoration: 'none', fontSize: 14, color: t.ink, whiteSpace: 'nowrap' }}>
                {phone ? 'Trade' : 'Sign in to trade'}</Link>
            </div>
          ))}
        </div>
        <p style={{ fontSize: 13, color: t.mute, marginTop: 14 }}>Prices from Coinbase and Kraken for crypto and Finnhub for US stocks, refreshed on the Plutus server about every 30 seconds. Paper money only.</p>
      </section>
    </div>
  );
}
