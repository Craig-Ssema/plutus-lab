// Hub endpoints: posts, replies, votes, the side rail, inbox and people search.
// A post can only reference a trade from the poster's own order history.

import { many, one, query } from '../lib/db.js';
import { publish } from '../lib/realtime.js';
import { ownImage } from '../lib/media.js';

const CHANNELS = ['general', 'btc', 'stocks', 'trading', 'analysis', 'duels', 'newcomers', 'random'];
const POSTS_PER_HOUR = 20;
const SYMBOL_RE = /^[A-Z0-9.]{1,10}$/;

// The columns every feed row needs. $1 = the viewer.
const POST_COLS = `
  p.id, p.content, p.image_url, p.created_at, p.sentiment, p.symbol, p.parent_id,
  pr.id AS author_id, pr.username, pr.full_name, pr.avatar_url,
  (p.user_id = $1) AS mine,
  EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.following_id = p.user_id) AS following,
  (SELECT count(*)::int FROM post_votes v WHERE v.post_id = p.id AND v.vote = 1)  AS agree,
  (SELECT count(*)::int FROM post_votes v WHERE v.post_id = p.id AND v.vote = -1) AS disagree,
  (SELECT v.vote FROM post_votes v WHERE v.post_id = p.id AND v.user_id = $1)    AS my_vote,
  (SELECT count(*)::int FROM posts r WHERE r.parent_id = p.id)                   AS replies,
  fill.fill,
  tag.tag`;

// The verified fill (only when the order is the author's own) and a short
// tag about the author: their best current place in a live competition.
const POST_JOINS = `
  JOIN profiles pr ON pr.id = p.user_id
  LEFT JOIN LATERAL (
    SELECT json_build_object('side', o.type, 'amount', o.amount, 'price', o.price,
                             'at', o.created_at, 'symbol', a.symbol, 'now', a.price) AS fill
      FROM orders o JOIN assets a ON a.id = o.asset_id
     WHERE o.id = p.order_id AND o.user_id = p.user_id) fill ON true
  LEFT JOIN LATERAL (
    SELECT '#' || s.rank || ' in ' || c.name AS tag
      FROM competition_entries e
      JOIN competitions c ON c.id = e.competition_id AND c.status = 'RUNNING' AND c.visibility = 'PUBLIC'
      JOIN LATERAL (SELECT rank FROM leaderboard_snapshots ls
                     WHERE ls.entry_id = e.id ORDER BY taken_at DESC LIMIT 1) s ON true
     WHERE e.user_id = p.user_id
     ORDER BY s.rank, c.ends_at DESC LIMIT 1) tag ON true`;

// ---- news: articles -> stories ------------------------------------------------
// The feeder stores articles as published (migration 014).
const STOP = new Set(('a an and are as at be but by for from has have how in into is it its of on or that the this to was were will with '
  + 'after amid over under new says said says report reports update stock stocks shares share market markets price prices today week why what '
  + 'could would should may might more than up down here heres you your our their they he she we not no just now still about').split(' '));
const words = (h) => new Set(String(h).toLowerCase()
  .replace(/\s+-\s+[A-Za-z .]+$/, '')                       // "... - Reuters"
  .replace(/[^a-z0-9$%. ]+/g, ' ').split(/\s+/)
  .map((w) => w.replace(/[.]+$/, '').replace(/(?<=..)s$/, ''))
  .filter((w) => w.length > 2 && !STOP.has(w)));
function jaccard(a, b) {
  let n = 0; for (const w of a) if (b.has(w)) n++;
  return n / (a.size + b.size - n || 1);
}
export function groupStories(articles) {
  const stories = [];
  for (const a of [...articles].sort((x, y) => new Date(x.published_at) - new Date(y.published_at))) {
    const w = words(a.headline);
    const at = +new Date(a.published_at);
    let best = null, bestScore = 0;
    for (const s of stories) {
      if (at - s.last > 36 * 3600e3) continue;
      const j = jaccard(w, s.words);
      const shared = a.related.some((r) => s.symbols.has(r));
      const score = j >= 0.45 || (shared && j >= 0.3) ? j : 0;
      if (score > bestScore) { best = s; bestScore = score; }
    }
    if (best) {
      best.articles.push(a); best.last = Math.max(best.last, at);
      a.related.forEach((r) => best.symbols.add(r));
    } else {
      stories.push({ words: w, first: at, last: at, symbols: new Set(a.related), articles: [a] });
    }
  }
  return stories.map((s) => {
    const lead = s.articles[0];
    const outlets = [...new Map(s.articles.map((x) => [x.source || 'Unknown', x])).values()];
    return {
      id: lead.id, title: lead.headline.replace(/\s+-\s+[A-Za-z .]+$/, ''), summary: lead.summary || null,
      url: lead.url, source: lead.source || 'Unknown outlet', image_url: lead.image_url, first_at: new Date(s.first).toISOString(),
      last_at: new Date(s.last).toISOString(), symbols: [...s.symbols].slice(0, 6),
      outlets: outlets.length, articles: s.articles.length,
      sources: outlets.map((x) => ({ source: x.source || 'Unknown outlet', headline: x.headline, url: x.url, published_at: x.published_at })),
    };
  });
}

export function mountHub(app, { requireAuth, wrap }) {
  // GET /api/hub/news?scope=all|crypto|stocks&symbol=BTC&sort=top|latest Public on purpose:
  // headlines and links, nothing about any user.
  app.get(['/api/hub/news', '/api/news'], wrap(async (req, res) => {
    const scope = ['crypto', 'stocks'].includes(req.query.scope) ? req.query.scope : 'all';
    const symbol = SYMBOL_RE.test(String(req.query.symbol || '').toUpperCase()) ? String(req.query.symbol).toUpperCase() : null;
    const sort = req.query.sort === 'latest' ? 'latest' : 'top';
    const known = await many(`SELECT symbol, type FROM assets`);
    const crypto = known.filter((k) => k.type === 'crypto').map((k) => k.symbol);
    const stocks = known.filter((k) => k.type === 'stock').map((k) => k.symbol);
    const where = [`published_at > now() - interval '${symbol ? '72 hours' : '48 hours'}'`];
    const args = [];
    if (symbol) { /* filtered after tagging, below */ }
    else if (scope === 'crypto') { args.push(crypto); where.push(`(category = 'crypto' OR related && $${args.length}::text[])`); }
    else if (scope === 'stocks') { args.push(stocks); where.push(`(category = 'company' OR related && $${args.length}::text[])`); }
    const rows = await many(
      `SELECT id, headline, summary, source, url, image_url, category, related, published_at
         FROM news_articles WHERE ${where.join(' AND ')}
        ORDER BY published_at DESC LIMIT ${symbol ? 1500 : 600}`, args);
    // Tag a story with an asset only when the text names it.
    const names = await many(`SELECT symbol, name FROM assets`);
    const ALIAS = { ETH: ['ether', 'ethereum'], DOGE: ['dogecoin'], LINK: ['chainlink'], DOT: ['polkadot'], AVAX: ['avalanche'],
                    ADA: ['cardano'], GOOGL: ['google', 'alphabet'], META: ['meta platforms', 'facebook'], JPM: ['jpmorgan'] };
    const matchers = names.map((n) => {
      const first = String(n.name || '').split(/[\s,.]+/)[0].toLowerCase();
      const words = [...new Set([first, ...(ALIAS[n.symbol] || [])].filter((w) => w && w.length > 3))];
      return { symbol: n.symbol, sym: new RegExp(`(^|[^A-Za-z])\\$?${n.symbol}([^A-Za-z]|$)`),
               name: words.length ? new RegExp(`\\b(${words.join('|')})\\b`, 'i') : null };
    });
    for (const r of rows) {
      const text = `${r.headline} ${r.summary || ''}`;
      r.related = matchers.filter((m) => m.sym.test(r.headline) || (m.name && m.name.test(text))).map((m) => m.symbol);
    }
    let stories = groupStories(symbol ? rows.filter((r) => r.related.includes(symbol)) : rows);
    const now = Date.now();
    stories.sort(sort === 'latest'
      ? (a, b) => new Date(b.last_at) - new Date(a.last_at)
      : (a, b) => (b.outlets * 3 - (now - new Date(b.last_at)) / 3600e3 / 8) - (a.outlets * 3 - (now - new Date(a.last_at)) / 3600e3 / 8));
    stories = stories.slice(0, 60);
    const latest = await one(`SELECT max(fetched_at) AS at FROM news_articles`);
    res.json({ stories, fetched_at: latest?.at ?? null, provider: 'Finnhub' });
  }));

  // ---- the floor ------------------------------------------------------------
  // tab: everyone (newest), following (people you follow, and you), top (most
  // agreed in the last 30 days). Replies are not listed here, only counted.
  app.get('/api/hub/feed', requireAuth, wrap(async (req, res) => {
    const tab = ['following', 'top'].includes(req.query.tab) ? req.query.tab : 'everyone';
    const before = req.query.before ? new Date(req.query.before) : null;
    const where = ['p.parent_id IS NULL'];
    const args = [req.auth.userId];
    if (tab === 'following')
      where.push(`(p.user_id = $1 OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = $1))`);
    if (tab === 'top') where.push(`p.created_at > now() - interval '30 days'`);
    if (before && !Number.isNaN(+before)) { args.push(before); where.push(`p.created_at < $${args.length}`); }
    const order = tab === 'top'
      ? `(SELECT coalesce(sum(v.vote), 0) FROM post_votes v WHERE v.post_id = p.id) DESC, p.created_at DESC`
      : 'p.created_at DESC';
    res.json(await many(
      `SELECT ${POST_COLS} FROM posts p ${POST_JOINS}
        WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 30`, args));
  }));

  app.get('/api/hub/posts/:id/replies', requireAuth, wrap(async (req, res) => {
    res.json(await many(
      `SELECT ${POST_COLS} FROM posts p ${POST_JOINS}
        WHERE p.parent_id = $2 ORDER BY p.created_at ASC LIMIT 100`,
      [req.auth.userId, req.params.id]));
  }));

  app.post('/api/hub/posts', requireAuth, wrap(async (req, res) => {
    const b = req.body || {};
    const content = String(b.content || '').trim();
    const img = ownImage(req.auth.userId, b.image_url);   // a picture or GIF the poster uploaded
    if (!img.ok) return res.status(400).json({ error: 'bad_image' });
    if (!content && !img.url) return res.status(400).json({ error: 'empty_post' });
    if (content.length > 500) return res.status(400).json({ error: 'too_long', max: 500 });

    const recent = await one(
      `SELECT count(*)::int AS n FROM posts WHERE user_id = $1 AND created_at > now() - interval '1 hour'`,
      [req.auth.userId]);
    if (recent.n >= POSTS_PER_HOUR) return res.status(429).json({ error: 'post_limit', limit: POSTS_PER_HOUR });

    let parentId = null;
    if (b.parent_id) {
      const parent = await one(`SELECT id, parent_id FROM posts WHERE id = $1`, [b.parent_id]);
      if (!parent) return res.status(404).json({ error: 'no_such_post' });
      parentId = parent.parent_id || parent.id;          // one level of replies
    }

    // The attached order must be the caller's own: user_id is in the WHERE.
    let orderId = null, orderSymbol = null;
    if (b.order_id) {
      const o = await one(
        `SELECT o.id, a.symbol FROM orders o JOIN assets a ON a.id = o.asset_id
          WHERE o.id = $1 AND o.user_id = $2`, [b.order_id, req.auth.userId]);
      if (!o) return res.status(404).json({ error: 'no_such_order' });
      orderId = o.id; orderSymbol = o.symbol;
    }

    let sentiment = null;
    let symbol = b.symbol ? String(b.symbol).toUpperCase() : orderSymbol;
    if (b.sentiment) {
      if (!['bull', 'bear'].includes(b.sentiment)) return res.status(400).json({ error: 'bad_sentiment' });
      if (!symbol || !SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'sentiment_needs_symbol' });
      const known = await one(`SELECT 1 FROM assets WHERE symbol = $1`, [symbol]);
      if (!known) return res.status(400).json({ error: 'unknown_symbol' });
      sentiment = b.sentiment;
    } else if (symbol && !orderId) symbol = null;          // a bare symbol means nothing without a lean

    const row = await one(
      `INSERT INTO posts (user_id, content, sentiment, symbol, order_id, parent_id, image_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [req.auth.userId, content, sentiment, symbol, orderId, parentId, img.url]);
    publish('feed', 'post', { id: row.id });
    res.status(201).json(row);
  }));

  app.delete('/api/hub/posts/:id', requireAuth, wrap(async (req, res) => {
    const row = await one(`DELETE FROM posts WHERE id = $1 AND user_id = $2 RETURNING id`,
                          [req.params.id, req.auth.userId]);
    if (!row) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  }));

  // vote: 1 agree, -1 disagree, 0 take it back. Not on your own post.
  app.post('/api/hub/posts/:id/vote', requireAuth, wrap(async (req, res) => {
    const vote = Number(req.body?.vote);
    if (![1, -1, 0].includes(vote)) return res.status(400).json({ error: 'bad_vote' });
    const p = await one(`SELECT user_id FROM posts WHERE id = $1`, [req.params.id]);
    if (!p) return res.status(404).json({ error: 'not_found' });
    if (p.user_id === req.auth.userId) return res.status(400).json({ error: 'own_post' });
    if (vote === 0) await query(`DELETE FROM post_votes WHERE post_id = $1 AND user_id = $2`, [req.params.id, req.auth.userId]);
    else await query(
      `INSERT INTO post_votes (post_id, user_id, vote) VALUES ($1,$2,$3)
       ON CONFLICT (post_id, user_id) DO UPDATE SET vote = EXCLUDED.vote, created_at = now()`,
      [req.params.id, req.auth.userId, vote]);
    const c = await one(
      `SELECT count(*) FILTER (WHERE vote = 1)::int AS agree, count(*) FILTER (WHERE vote = -1)::int AS disagree
         FROM post_votes WHERE post_id = $1`, [req.params.id]);
    res.json({ ...c, my_vote: vote || null });
  }));

  // ---- the side rail -----------------------------------------------------------
  app.get('/api/hub/rail', requireAuth, wrap(async (req, res) => {
    const rooms = await many(
      `SELECT ch AS channel,
              (SELECT count(DISTINCT m.user_id)::int FROM community_messages m
                WHERE m.channel = ch AND m.created_at > now() - interval '1 hour') AS active,
              (SELECT count(*)::int FROM community_messages m
                WHERE m.channel = ch AND m.created_at > now() - interval '24 hours') AS today
         FROM unnest($1::text[]) ch`, [CHANNELS]);
    rooms.sort((a, b) => b.active - a.active || b.today - a.today);
    // Most posted: symbols named by bull/bear posts and fills, plus $TICKER
    // mentions, over the last 7 days, counted only for real assets.
    const most = await many(
      `WITH m AS (
         SELECT symbol AS s FROM posts WHERE symbol IS NOT NULL AND created_at > now() - interval '7 days'
         UNION ALL
         SELECT upper((regexp_matches(content, '\\$([A-Za-z]{2,6})\\M', 'g'))[1])
           FROM posts WHERE created_at > now() - interval '7 days')
       SELECT m.s AS symbol, count(*)::int AS n FROM m JOIN assets a ON a.symbol = m.s
        GROUP BY m.s ORDER BY n DESC, m.s LIMIT 6`);
    const online = await one(
      `SELECT count(*)::int AS n FROM online_users WHERE last_seen > now() - interval '5 minutes'`);
    res.json({ rooms, most, online: online?.n ?? 0 });
  }));

  // ---- chat drawer --------------------------------------------------------------
  app.get('/api/hub/channels', requireAuth, wrap(async (_req, res) => res.json(CHANNELS)));

  // Direct-message inbox: the latest message with each person, and how many
  // of theirs you have not read. Only conversations the caller is part of.
  app.get('/api/dm', requireAuth, wrap(async (req, res) => {
    res.json(await many(
      `WITH mine AS (
         SELECT CASE WHEN sender_id = $1 THEN receiver_id ELSE sender_id END AS other,
                CASE WHEN message = '' AND image_url IS NOT NULL THEN 'Sent a picture' ELSE message END AS message,
                created_at, sender_id, read, receiver_id
           FROM direct_messages WHERE sender_id = $1 OR receiver_id = $1),
       last AS (SELECT DISTINCT ON (other) other, message, created_at, (sender_id = $1) AS from_me
                  FROM mine ORDER BY other, created_at DESC)
       SELECT l.other AS user_id, p.username, p.avatar_url, l.message, l.created_at, l.from_me,
              (SELECT count(*)::int FROM mine x WHERE x.other = l.other AND x.receiver_id = $1 AND NOT x.read) AS unread,
              EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.following_id = l.other) AS following,
              EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = l.other AND f.following_id = $1) AS follows_you
         FROM last l JOIN profiles p ON p.id = l.other
        ORDER BY l.created_at DESC LIMIT 50`, [req.auth.userId]));
  }));

  // Groups you can see, with member counts and when they last spoke, plus any
  // pending invite to you. Private groups appear only to members and invitees.
  app.get('/api/hub/groups', requireAuth, wrap(async (req, res) => {
    res.json(await many(
      `SELECT g.id, g.name, g.description, g.is_private,
              (SELECT count(*)::int FROM group_members m WHERE m.group_id = g.id) AS members,
              (SELECT max(created_at) FROM group_messages x WHERE x.group_id = g.id) AS last_at,
              EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = $1) AS is_member,
              (SELECT gi.id FROM group_invites gi WHERE gi.group_id = g.id AND gi.invitee_id = $1
                  AND gi.status = 'pending' LIMIT 1) AS invite_id
         FROM groups g
        WHERE NOT g.is_private
           OR EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = $1)
           OR EXISTS (SELECT 1 FROM group_invites gi WHERE gi.group_id = g.id AND gi.invitee_id = $1 AND gi.status = 'pending')
        ORDER BY is_member DESC, last_at DESC NULLS LAST, members DESC LIMIT 60`,
      [req.auth.userId]));
  }));

  // Delete a group you created (members, invites and messages cascade).
  // created_by is in the WHERE: anyone else's group id matches no row.
  app.delete('/api/hub/groups/:id', requireAuth, wrap(async (req, res) => {
    const row = await one(`DELETE FROM groups WHERE id = $1 AND created_by = $2 RETURNING id`,
                          [req.params.id, req.auth.userId]);
    if (!row) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  }));

  // ---- people ---------------------------------------------------------------------
  // Search by username prefix, or (no q) suggestions: the most-followed traders
  // you do not follow yet. Public columns only.
  app.get('/api/hub/people', requireAuth, wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().replace(/^@/, '');
    if (q && !/^[A-Za-z0-9_.-]{1,32}$/.test(q)) return res.json([]);
    res.json(await many(
      `SELECT p.id, p.username, p.full_name, p.bio, p.avatar_url,
              (SELECT count(*)::int FROM follows f WHERE f.following_id = p.id) AS followers,
              EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.following_id = p.id) AS following,
              EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = p.id AND f.following_id = $1) AS follows_you
         FROM profiles p JOIN users u ON u.id = p.id AND u.deleted_at IS NULL
        WHERE p.id <> $1 AND p.username IS NOT NULL
          AND ($2 = '' OR lower(p.username) LIKE lower($2) || '%')
          AND ($2 <> '' OR NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.following_id = p.id))
          AND p.username NOT LIKE 'ordtest%'
        ORDER BY followers DESC, p.username LIMIT 20`, [req.auth.userId, q]));
  }));
}
