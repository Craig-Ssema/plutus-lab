// Picture upload and serving for avatars and post/message images. Buckets are an allowlist,
// the server picks the file name, and the file content is checked to be a real image.

import express from 'express';
import { promises as fs } from 'fs';
import crypto from 'crypto';
import path from 'path';
import { config } from '../lib/config.js';
import { one } from '../lib/db.js';

// Magic bytes -> extension.
function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 6).toString('ascii') === 'GIF89a' ||
      buf.slice(0, 6).toString('ascii') === 'GIF87a') return 'gif';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' &&
      buf.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

// Uploads per user per hour.
const UPLOADS_PER_HOUR = 30;
const recent = new Map();   // userId -> timestamps of uploads in the last hour
function overLimit(userId) {
  const now = Date.now();
  const list = (recent.get(userId) || []).filter((t) => now - t < 3600_000);
  if (list.length >= UPLOADS_PER_HOUR) { recent.set(userId, list); return true; }
  list.push(now); recent.set(userId, list);
  return false;
}

export function mountStorage(app, { requireAuth, wrap }) {
  const raw = express.raw({
    type: () => true,               // the body is bytes whatever the client claims
    limit: config.storage.maxBytes,
  });

  app.post('/api/storage/:bucket/:path', requireAuth, raw, wrap(async (req, res) => {
    const bucket = req.params.bucket;
    if (!config.storage.buckets.includes(bucket))
      return res.status(400).json({ error: 'unknown_bucket' });

    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0)
      return res.status(400).json({ error: 'empty_body' });

    const ext = sniff(body);
    if (!ext) return res.status(415).json({ error: 'not_an_image' });
    if (overLimit(req.auth.userId)) return res.status(429).json({ error: 'upload_limit', limit: UPLOADS_PER_HOUR });

    // Name derived from the session, NOT from req.params.path.
    const name = `${req.auth.userId}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const dir  = path.join(config.storage.dir, bucket);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, name), body);

    const url = `/api/storage/${bucket}/${name}`;
    // Point the profile at the new avatar here rather than making the client do it: the app's old flow
    // was upload-then-update, and a failure between the two left a file nobody references.
    if (bucket === 'avatars')
      await one(`UPDATE profiles SET avatar_url = $2 WHERE id = $1 RETURNING id`,
                [req.auth.userId, url]);

    res.status(201).json({ path: name, publicUrl: url, fullPath: url });
  }));

  app.get('/api/storage/:bucket/:name', wrap(async (req, res) => {
    const bucket = req.params.bucket;
    if (!config.storage.buckets.includes(bucket))
      return res.status(404).json({ error: 'not_found' });

    // Basename collapses any traversal the router let through, and the result is checked against the
    // shape we generate.
    const name = path.basename(req.params.name);
    if (!/^[0-9a-f-]{36}-[0-9a-f]{16}\.(png|jpg|gif|webp)$/i.test(name))
      return res.status(404).json({ error: 'not_found' });

    const file = path.join(config.storage.dir, bucket, name);
    let buf;
    try { buf = await fs.readFile(file); }
    catch { return res.status(404).json({ error: 'not_found' }); }

    const ext = name.split('.').pop().toLowerCase();
    res.set('Content-Type', MIME[ext] || 'application/octet-stream');
    // Even though only sniffed images are stored, tell the browser not to
    // second-guess the type, and refuse to render it as a document.
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  }));
}
