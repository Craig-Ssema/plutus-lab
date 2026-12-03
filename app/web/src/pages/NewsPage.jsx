import React from 'react';
import { Link } from 'react-router-dom';
import V3Frame from '@/v3/V3Frame';
import { COND, SANS } from '@/v3/theme';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { News } from '@/pages/HubPage';

// News on its own page (board "V3News", the guest nav's News). Signed-in
// users also have it as a tab on the Hub; the content is the same.
export default function NewsPage() {
  const { user } = useAuth();
  return (
    <V3Frame title="News">{({ t, narrow }) => (
      <div style={{ fontFamily: SANS, color: t.ink, paddingBottom: narrow ? 96 : 56 }}>
        <section style={{ padding: narrow ? '18px 0 14px' : '28px 0 18px', borderBottom: `2px solid ${t.ink}`, display: 'flex', alignItems: 'flex-end', gap: 24, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontFamily: COND, fontWeight: 700, fontSize: narrow ? 40 : 52, lineHeight: 1 }}>News</h1>
          <span style={{ marginLeft: narrow ? 0 : 'auto', fontSize: 14, color: t.mute }}>
            {user ? <>Talk about it on the <Link to="/hub" style={{ color: t.ink }}>Hub</Link>.</> : <><Link to="/signup" style={{ color: t.ink }}>Create an account</Link> to discuss stories and trade on them.</>}
          </span>
        </section>
        <News t={t} phone={narrow} />
      </div>
    )}</V3Frame>
  );
}
