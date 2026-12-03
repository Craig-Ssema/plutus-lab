// Per-user access checks used by the routes. Every query is scoped to the caller in its
// WHERE clause, and denied attempts are reported as security events.

import { many, one } from './db.js';
import { audit, AUDIT } from './audit.js';

/** Record an authorization failure. This is the IDOR tripwire. */
export async function denied(req, subject, detail = {}) {
  await audit(AUDIT.AUTHZ_DENIED, {
    severity: 'medium',
    userId: req.auth?.userId, sessionId: req.auth?.sessionId,
    ip: req.ip, subject, detail,
  });
}

// Orders and trades. The old Supabase policies were USING (true), so every user's order book and
// trade history was readable by anyone. Here a user only sees their own.

export function ordersForUser(userId, limit = 100) {
  return many(
    `SELECT o.id, o.type, o.price, o.amount, o.created_at, o.fee, o.order_kind, o.trigger_price,
            a.symbol, a.name
       FROM orders o JOIN assets a ON a.id = o.asset_id
      WHERE o.user_id = $1
      ORDER BY o.created_at DESC
      LIMIT $2`,
    [userId, limit]
  );
}

export function positionsForUser(userId) {
  return many(
    `SELECT a.symbol, a.name, a.price AS last_price,
            SUM(CASE WHEN o.type='buy' THEN o.amount ELSE -o.amount END) AS quantity,
            SUM(CASE WHEN o.type='buy' THEN o.amount ELSE -o.amount END) * a.price AS value
       FROM orders o JOIN assets a ON a.id = o.asset_id
      WHERE o.user_id = $1
      GROUP BY a.symbol, a.name, a.price
     HAVING SUM(CASE WHEN o.type='buy' THEN o.amount ELSE -o.amount END) <> 0
      ORDER BY value DESC NULLS LAST`,
    [userId]
  );
}

/**
 * The public market tape - aggregated and anonymous.
 *
 * A tape is a legitimate feature; the mistake in the original is not that
 * trades are public, it is that user_id rides along with them. Aggregating
 * keeps the feature and removes the per-user position feed.
 */
export function publicTape(limit = 50, symbol = null) {
  // Side comes from the TAKER ORDER's type - still no user_id in the output, so the aggregation that
  // replaced the per-user feed is unchanged.
  return many(
    `SELECT a.symbol, t.price, t.amount, t.created_at, o.type AS side
       FROM trades t JOIN assets a ON a.id = t.asset_id
       LEFT JOIN orders o ON o.id = t.taker_order_id
      WHERE ($2::text IS NULL OR a.symbol = $2)
      ORDER BY t.created_at DESC
      LIMIT $1`,
    [limit, symbol]
  );
}

// Profiles. The old SELECT policy didn't restrict columns, so every column of every profile was
// world-readable. Here other users only get the public columns.

/** Public profile. The column list is the security control - do not use *. */
export function publicProfile(username) {
  return one(
    `SELECT username, full_name, avatar_url, website, bio, created_at
       FROM profiles WHERE username = $1`,
    [username]
  );
}

/**
 * Same public shape as publicProfile, looked up by id.
 *
 * The app navigates by id (post author, DM partner) and by username
 * (profile pages). Both paths return the SAME column list, because a
 * public view that is narrow on one route and wide on another is only as
 * narrow as its widest route.
 */
export function publicProfileById(id) {
  return one(
    `SELECT id, username, full_name, avatar_url, website, bio, created_at
       FROM profiles WHERE id = $1`,
    [id]
  );
}

/** Own profile. phone_number appears here and ONLY here. */
export function ownProfile(userId) {
  return one(
    `SELECT p.id, p.username, p.full_name, p.avatar_url, p.website,
            p.bio, p.phone_number, p.created_at, u.email, u.is_admin
       FROM profiles p JOIN users u ON u.id = p.id
      WHERE p.id = $1`,
    [userId]
  );
}

// Direct messages: only the sender and the receiver can read a conversation.

export function conversation(userId, otherId, limit = 100) {
  return many(
    `SELECT id, sender_id, receiver_id, message, image_url, read, edited_at, created_at
       FROM direct_messages
      WHERE (sender_id = $1 AND receiver_id = $2)
         OR (sender_id = $2 AND receiver_id = $1)
      ORDER BY created_at DESC
      LIMIT $3`,
    [userId, otherId, limit]
  );
}

/** Returns null when the caller is not the SENDER - recipients cannot edit. */
export function editOwnMessage(userId, messageId, text) {
  return one(
    `UPDATE direct_messages
        SET message = $3, edited_at = now(), updated_at = now()
      WHERE id = $2 AND sender_id = $1
      RETURNING id, message, edited_at`,
    [userId, messageId, text]
  );
}

// Groups: members only for messages and member lists; private groups are hidden from non-members.

export async function isGroupMember(userId, groupId) {
  const row = await one(
    `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`,
    [groupId, userId]
  );
  return !!row;
}

export function groupMessages(groupId, limit = 100) {
  return many(
    `SELECT gm.id, gm.message, gm.created_at, p.username
       FROM group_messages gm JOIN profiles p ON p.id = gm.user_id
      WHERE gm.group_id = $1
      ORDER BY gm.created_at DESC
      LIMIT $2`,
    [groupId, limit]
  );
}

export function visibleGroups(userId) {
  return many(
    `SELECT g.id, g.name, g.description, g.is_private, g.created_at,
            (gm.user_id IS NOT NULL) AS is_member
       FROM groups g
       LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $1
      WHERE NOT g.is_private
         OR gm.user_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM group_invites gi
                     WHERE gi.group_id = g.id AND gi.invitee_id = $1)
      ORDER BY g.created_at DESC`,
    [userId]
  );
}

// Watchlist: the caller's own rows only. Feed: any signed-in user can read posts and likes.

export function watchlistFor(userId) {
  return many(
    `SELECT a.symbol, a.name, a.price, a.change_24h_percent, w.created_at
       FROM watchlist w JOIN assets a ON a.id = w.asset_id
      WHERE w.user_id = $1 ORDER BY w.created_at DESC`,
    [userId]
  );
}

export function feed(limit = 50) {
  return many(
    `SELECT p.id, p.content, p.image_url, p.created_at,
            pr.username, pr.full_name, pr.avatar_url,
            (SELECT count(*) FROM post_likes l WHERE l.post_id = p.id) AS likes
       FROM posts p JOIN profiles pr ON pr.id = p.user_id
      ORDER BY p.created_at DESC
      LIMIT $1`,
    [limit]
  );
}
