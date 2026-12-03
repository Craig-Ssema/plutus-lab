// Checks which picture URLs a user may attach to a post, message or profile:
// only files that user uploaded to our own storage.

const SHAPE = /^\/api\/storage\/(avatars|media)\/([0-9a-f-]{36})-[0-9a-f]{16}\.(png|jpg|gif|webp)$/i;

/**
 * { ok: true, url } for an empty value (url null) or the user's own file in
 * `bucket`; { ok: false } for anything else.
 */
export function ownImage(userId, value, bucket = 'media') {
  if (value == null || value === '') return { ok: true, url: null };
  const m = SHAPE.exec(String(value));
  if (!m || m[1] !== bucket || m[2].toLowerCase() !== String(userId).toLowerCase()) return { ok: false };
  return { ok: true, url: m[0] };
}
