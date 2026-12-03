// Write endpoints used by the front end: profile, posts, likes, chat, direct messages,
// groups, follows, watchlist and presence. Every query is scoped to the caller.

import { many, one, query } from '../lib/db.js';
import * as scope from '../lib/scope.js';
import { publish } from '../lib/realtime.js';
import { ownImage } from '../lib/media.js';

export function mountSocial(app, { requireAuth, wrap }) {
  // ---- profiles ----------------------------------------------------------

  app.get('/api/users/by-id/:id', requireAuth, wrap(async (req, res) => {
    // Public shape only - explicit column list, no phone_number.
    const p = await scope.publicProfileById(req.params.id);
    if (!p) return res.status(404).json({ error: 'not_found' });
    res.json(p);
  }));

  app.patch('/api/me', requireAuth, wrap(async (req, res) => {
    // Allow-list, not a spread of req.body.
    const allowed = ['username', 'full_name', 'avatar_url', 'website', 'bio',
                     'phone_number', 'show_holdings', 'dm_open'];
    const patch = Object.fromEntries(
      Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
    if (!Object.keys(patch).length)
      return res.status(400).json({ error: 'nothing_to_update' });
    for (const k of ['show_holdings', 'dm_open'])
      if (k in patch && typeof patch[k] !== 'boolean') return res.status(400).json({ error: 'bad_value', field: k });
    if ('username' in patch && !/^[A-Za-z0-9_.-]{3,32}$/.test(String(patch.username)))
      return res.status(400).json({ error: 'bad_username' });
    if ('bio' in patch && String(patch.bio || '').length > 300) return res.status(400).json({ error: 'bio_too_long' });
    // A profile picture is your own upload or nothing (null removes it).
    if ('avatar_url' in patch) {
      const a = ownImage(req.auth.userId, patch.avatar_url, 'avatars');
      if (!a.ok) return res.status(400).json({ error: 'bad_image' });
      patch.avatar_url = a.url;
    }

    const cols = Object.keys(patch);
    const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
    const row = await one(
      `UPDATE profiles SET ${sets}, updated_at = now()
        WHERE id = $1 RETURNING username, full_name, avatar_url, website, bio`,
      [req.auth.userId, ...cols.map((c) => patch[c])]);
    res.json(row);
  }));

  // ---- feed ---------------------------------------------------------------

  app.post('/api/feed', requireAuth, wrap(async (req, res) => {
    const { content, image_url, trade_data } = req.body || {};
    if (!content && !image_url)
      return res.status(400).json({ error: 'empty_post' });
    if (content && content.length > 500)
      return res.status(400).json({ error: 'too_long' });
    const img = ownImage(req.auth.userId, image_url);
    if (!img.ok) return res.status(400).json({ error: 'bad_image' });

    const row = await one(
      `INSERT INTO posts (user_id, content, image_url, trade_data)
       VALUES ($1,$2,$3,$4) RETURNING id, content, image_url, trade_data, created_at`,
      [req.auth.userId, content || '', img.url,
       trade_data ? JSON.stringify(trade_data) : null]);
    publish('feed', 'post', row);
    res.status(201).json(row);
  }));

  app.delete('/api/feed/:id', requireAuth, wrap(async (req, res) => {
    // User_id in the WHERE, so someone else's post id matches no row.
    const row = await one(
      `DELETE FROM posts WHERE id = $1 AND user_id = $2 RETURNING id`,
      [req.params.id, req.auth.userId]);
    if (!row) { await scope.denied(req, `post:${req.params.id}`, { action: 'delete' });
                return res.status(404).json({ error: 'not_found' }); }
    res.json({ ok: true });
  }));

  app.get('/api/feed/:id/likes', requireAuth, wrap(async (req, res) => {
    res.json(await many(
      `SELECT l.user_id, p.username FROM post_likes l
         JOIN profiles p ON p.id = l.user_id WHERE l.post_id = $1`,
      [req.params.id]));
  }));

  app.post('/api/feed/:id/like', requireAuth, wrap(async (req, res) => {
    await query(
      `INSERT INTO post_likes (post_id, user_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [req.params.id, req.auth.userId]);
    res.status(201).json({ ok: true });
  }));

  app.delete('/api/feed/:id/like', requireAuth, wrap(async (req, res) => {
    await query(`DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2`,
                [req.params.id, req.auth.userId]);
    res.json({ ok: true });
  }));

  // ---- community chat -----------------------------------------------------

  app.post('/api/chat/:channel', requireAuth, wrap(async (req, res) => {
    const { message, image_url, trade_data } = req.body || {};
    if (!message && !image_url) return res.status(400).json({ error: 'empty_message' });
    const img = ownImage(req.auth.userId, image_url);
    if (!img.ok) return res.status(400).json({ error: 'bad_image' });
    const row = await one(
      `INSERT INTO community_messages (user_id, channel, message, image_url, trade_data)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, channel, message, image_url, trade_data, created_at`,
      [req.auth.userId, req.params.channel, message || '', img.url,
       trade_data ? JSON.stringify(trade_data) : null]);
    // publicProfileById, not ownProfile: ownProfile carries phone_number and
    // email, and this object is broadcast to every subscriber on the channel.
    const me = await scope.publicProfileById(req.auth.userId);
    publish(`chat:${req.params.channel}`, 'message', { ...row, username: me?.username });
    res.status(201).json(row);
  }));

  app.delete('/api/chat/message/:id', requireAuth, wrap(async (req, res) => {
    const row = await one(
      `DELETE FROM community_messages WHERE id = $1 AND user_id = $2 RETURNING id`,
      [req.params.id, req.auth.userId]);
    if (!row) { await scope.denied(req, `message:${req.params.id}`, { action: 'delete' });
                return res.status(404).json({ error: 'not_found' }); }
    res.json({ ok: true });
  }));

  // ---- direct messages ----------------------------------------------------

  app.get('/api/dm/:otherId', requireAuth, wrap(async (req, res) => {
    // scope.conversation puts the caller on BOTH sides of the OR, so a conversation the caller is not
    // part of returns zero rows rather than someone else's thread.
    res.json(await scope.conversation(req.auth.userId, req.params.otherId,
                                      Number(req.query.limit) || 100));
  }));

  app.post('/api/dm/:otherId', requireAuth, wrap(async (req, res) => {
    const { message, image_url } = req.body || {};
    const img = ownImage(req.auth.userId, image_url);
    if (!img.ok) return res.status(400).json({ error: 'bad_image' });
    if (!message && !img.url) return res.status(400).json({ error: 'empty_message' });
    if (message && String(message).length > 1000) return res.status(400).json({ error: 'too_long', max: 1000 });
    if (req.params.otherId === req.auth.userId)
      return res.status(400).json({ error: 'cannot_dm_self' });

    const exists = await one(`SELECT 1 FROM profiles WHERE id = $1`, [req.params.otherId]);
    if (!exists) return res.status(404).json({ error: 'no_such_user' });
    // Privacy setting: someone who closed DMs hears only from people they follow, or
    // people they have already written to.
    const open = await one(
      `SELECT p.dm_open
              OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = p.id AND f.following_id = $2)
              OR EXISTS (SELECT 1 FROM direct_messages d WHERE d.sender_id = p.id AND d.receiver_id = $2) AS ok
         FROM profiles p WHERE p.id = $1`, [req.params.otherId, req.auth.userId]);
    if (!open?.ok) return res.status(403).json({ error: 'dms_closed' });

    const row = await one(
      `INSERT INTO direct_messages (sender_id, receiver_id, message, image_url)
       VALUES ($1,$2,$3,$4)
       RETURNING id, sender_id, receiver_id, message, image_url, read, created_at`,
      [req.auth.userId, req.params.otherId, message || '', img.url]);

    // Addressed to the recipient's own channel.
    publish(`user:${req.params.otherId}`, 'dm', row);
    res.status(201).json(row);
  }));

  app.patch('/api/dm/message/:id', requireAuth, wrap(async (req, res) => {
    const { message } = req.body || {};
    if (!message) return res.status(400).json({ error: 'empty_message' });
    // Sender-only by construction. The original policy let the RECIPIENT
    // rewrite the sender's words; see the note in scope.js.
    const row = await scope.editOwnMessage(req.auth.userId, req.params.id, message);
    if (!row) { await scope.denied(req, `dm:${req.params.id}`, { action: 'edit' });
                return res.status(404).json({ error: 'not_found' }); }
    res.json(row);
  }));

  app.post('/api/dm/:otherId/read', requireAuth, wrap(async (req, res) => {
    // Only messages sent TO the caller can be marked read by the caller.
    const r = await query(
      `UPDATE direct_messages SET read = true
        WHERE receiver_id = $1 AND sender_id = $2 AND read = false`,
      [req.auth.userId, req.params.otherId]);
    res.json({ ok: true, marked: r.rowCount });
  }));

  // ---- groups -------------------------------------------------------------

  app.post('/api/groups', requireAuth, wrap(async (req, res) => {
    const { name, description, is_private } = req.body || {};
    if (!name) return res.status(400).json({ error: 'name_required' });

    const g = await one(
      `INSERT INTO groups (name, description, is_private, created_by)
       VALUES ($1,$2,$3,$4) RETURNING id, name, description, is_private, created_at`,
      [name, description || '', !!is_private, req.auth.userId]);
    // 'admin', not 'owner': group_members.role has a CHECK constraint of
    // ('member','admin') and there is no owner role in this schema.
    await query(
      `INSERT INTO group_members (group_id, user_id, role) VALUES ($1,$2,'admin')`,
      [g.id, req.auth.userId]);
    res.status(201).json(g);
  }));

  app.get('/api/groups/:id/members', requireAuth, wrap(async (req, res) => {
    // Membership is checked before the roster is returned: for a private
    // group the roster is itself the private thing.
    if (!await scope.isGroupMember(req.auth.userId, req.params.id)) {
      await scope.denied(req, `group:${req.params.id}`, { action: 'members' });
      return res.status(403).json({ error: 'not_a_member' });
    }
    res.json(await many(
      // joined_at, not created_at - group_members is the one table in this
      // schema that names its timestamp differently.
      `SELECT gm.user_id, gm.role, gm.joined_at, p.username, p.avatar_url
         FROM group_members gm JOIN profiles p ON p.id = gm.user_id
        WHERE gm.group_id = $1 ORDER BY gm.joined_at`, [req.params.id]));
  }));

  app.post('/api/groups/:id/join', requireAuth, wrap(async (req, res) => {
    const g = await one(`SELECT id, is_private FROM groups WHERE id = $1`, [req.params.id]);
    if (!g) return res.status(404).json({ error: 'not_found' });

    if (g.is_private) {
      // A private group needs an invite addressed to THIS caller.
      const inv = await one(
        `SELECT 1 FROM group_invites
          WHERE group_id = $1 AND invitee_id = $2 AND status = 'pending'`,
        [req.params.id, req.auth.userId]);
      if (!inv) {
        await scope.denied(req, `group:${req.params.id}`, { action: 'join' });
        return res.status(403).json({ error: 'invite_required' });
      }
      await query(
        `UPDATE group_invites SET status = 'accepted'
          WHERE group_id = $1 AND invitee_id = $2`, [req.params.id, req.auth.userId]);
    }

    await query(
      `INSERT INTO group_members (group_id, user_id, role) VALUES ($1,$2,'member')
       ON CONFLICT DO NOTHING`, [req.params.id, req.auth.userId]);
    res.status(201).json({ ok: true });
  }));

  app.delete('/api/groups/:id/leave', requireAuth, wrap(async (req, res) => {
    await query(`DELETE FROM group_members WHERE group_id = $1 AND user_id = $2`,
                [req.params.id, req.auth.userId]);
    res.json({ ok: true });
  }));

  app.post('/api/groups/:id/messages', requireAuth, wrap(async (req, res) => {
    const { message } = req.body || {};
    if (!message) return res.status(400).json({ error: 'empty_message' });
    if (!await scope.isGroupMember(req.auth.userId, req.params.id)) {
      await scope.denied(req, `group:${req.params.id}`, { action: 'post' });
      return res.status(403).json({ error: 'not_a_member' });
    }
    const row = await one(
      `INSERT INTO group_messages (group_id, user_id, message)
       VALUES ($1,$2,$3) RETURNING id, message, created_at`,
      [req.params.id, req.auth.userId, message]);
    const me = await scope.publicProfileById(req.auth.userId);
    publish(`group:${req.params.id}`, 'message', { ...row, username: me?.username });
    res.status(201).json(row);
  }));

  // ---- group invites ------------------------------------------------------

  app.get('/api/groups/invites', requireAuth, wrap(async (req, res) => {
    // Invites addressed to the caller. Not "invites for groups the caller
    // can see" - that would leak who else was invited.
    res.json(await many(
      `SELECT gi.id, gi.status, gi.created_at, g.id AS group_id, g.name AS group_name,
              p.username AS inviter
         FROM group_invites gi
         JOIN groups g ON g.id = gi.group_id
         JOIN profiles p ON p.id = gi.inviter_id
        WHERE gi.invitee_id = $1 AND gi.status = 'pending'
        ORDER BY gi.created_at DESC`, [req.auth.userId]));
  }));

  app.post('/api/groups/:id/invites', requireAuth, wrap(async (req, res) => {
    const { invitee_id } = req.body || {};
    if (!invitee_id) return res.status(400).json({ error: 'invitee_required' });
    if (!await scope.isGroupMember(req.auth.userId, req.params.id)) {
      await scope.denied(req, `group:${req.params.id}`, { action: 'invite' });
      return res.status(403).json({ error: 'not_a_member' });
    }
    const row = await one(
      `INSERT INTO group_invites (group_id, inviter_id, invitee_id, status)
       VALUES ($1,$2,$3,'pending')
       ON CONFLICT (group_id, invitee_id) DO UPDATE SET status = 'pending'
       RETURNING id, status, created_at`,
      [req.params.id, req.auth.userId, invitee_id]);
    publish(`user:${invitee_id}`, 'group_invite', row);
    res.status(201).json(row);
  }));

  app.patch('/api/groups/invites/:id', requireAuth, wrap(async (req, res) => {
    const { status } = req.body || {};
    if (!['accepted', 'declined'].includes(status))
      return res.status(400).json({ error: 'bad_status' });
    // invitee_id in the WHERE: only the person invited can answer.
    const row = await one(
      `UPDATE group_invites SET status = $3
        WHERE id = $1 AND invitee_id = $2 AND status = 'pending'
        RETURNING id, group_id, status`,
      [req.params.id, req.auth.userId, status]);
    if (!row) { await scope.denied(req, `invite:${req.params.id}`, { action: status });
                return res.status(404).json({ error: 'not_found' }); }
    if (status === 'accepted')
      await query(
        `INSERT INTO group_members (group_id, user_id, role) VALUES ($1,$2,'member')
         ON CONFLICT DO NOTHING`, [row.group_id, req.auth.userId]);
    res.json(row);
  }));

  // ---- follows ------------------------------------------------------------

  app.get('/api/users/:id/followers', requireAuth, wrap(async (req, res) => {
    res.json(await many(
      `SELECT f.follower_id, p.username, p.full_name, p.avatar_url, f.created_at
         FROM follows f JOIN profiles p ON p.id = f.follower_id
        WHERE f.following_id = $1 ORDER BY f.created_at DESC`, [req.params.id]));
  }));

  app.post('/api/users/:id/follow', requireAuth, wrap(async (req, res) => {
    if (req.params.id === req.auth.userId)
      return res.status(400).json({ error: 'cannot_follow_self' });
    // follower_id comes from the session, never the body. If the client
    // supplied it, anyone could make anyone follow anyone.
    await query(
      `INSERT INTO follows (follower_id, following_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [req.auth.userId, req.params.id]);
    res.status(201).json({ ok: true });
  }));

  app.delete('/api/users/:id/follow', requireAuth, wrap(async (req, res) => {
    await query(`DELETE FROM follows WHERE follower_id = $1 AND following_id = $2`,
                [req.auth.userId, req.params.id]);
    res.json({ ok: true });
  }));

  // ---- watchlist ----------------------------------------------------------
  // Writes go to `watchlist` (user_id, asset_id), which is what the existing GET /api/me/watchlist
  // reads through scope.watchlistFor.

  app.post('/api/me/watchlist', requireAuth, wrap(async (req, res) => {
    const { symbol } = req.body || {};
    if (!symbol) return res.status(400).json({ error: 'symbol_required' });
    const asset = await one(`SELECT id FROM assets WHERE symbol = $1`, [symbol]);
    if (!asset) return res.status(404).json({ error: 'unknown_symbol' });
    await query(
      `INSERT INTO watchlist (user_id, asset_id) VALUES ($1,$2)
       ON CONFLICT (user_id, asset_id) DO NOTHING`, [req.auth.userId, asset.id]);
    res.status(201).json({ ok: true, symbol });
  }));

  app.delete('/api/me/watchlist/:symbol', requireAuth, wrap(async (req, res) => {
    const r = await query(
      `DELETE FROM watchlist w USING assets a
        WHERE w.asset_id = a.id AND w.user_id = $1 AND a.symbol = $2`,
      [req.auth.userId, req.params.symbol]);
    res.json({ ok: true, removed: r.rowCount });
  }));

  // ---- presence -----------------------------------------------------------

  app.post('/api/presence', requireAuth, wrap(async (req, res) => {
    await query(
      `INSERT INTO online_users (user_id, last_seen)
       VALUES ($1, timezone('utc', now()))
       ON CONFLICT (user_id) DO UPDATE SET last_seen = timezone('utc', now())`,
      [req.auth.userId]);
    res.json({ ok: true });
  }));

  app.get('/api/presence', requireAuth, wrap(async (req, res) => {
    // Anyone seen in the last two minutes.
    res.json(await many(
      `SELECT o.user_id, p.username, p.avatar_url, o.last_seen
         FROM online_users o JOIN profiles p ON p.id = o.user_id
        WHERE o.last_seen > timezone('utc', now()) - interval '2 minutes'
        ORDER BY p.username`));
  }));

  app.delete('/api/presence', requireAuth, wrap(async (req, res) => {
    await query(`DELETE FROM online_users WHERE user_id = $1`, [req.auth.userId]);
    res.json({ ok: true });
  }));
}
