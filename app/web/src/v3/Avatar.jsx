import React, { useState } from 'react';
import { SANS } from './theme';

// A round profile picture, or the person's initials when they have none (or
// the picture fails to load). `you` gives the gold ring used for yourself.
export function initialsOf(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || '?';
}

export default function Avatar({ t, name, url, size = 36, you = false, style }) {
  const [broken, setBroken] = useState(false);
  const box = {
    width: size, height: size, flex: 'none', borderRadius: '50%', overflow: 'hidden', display: 'grid', placeItems: 'center',
    background: you ? t.brand : t.chip, color: you ? '#111317' : t.ink, font: `600 ${Math.max(10, Math.round(size * 0.36))}px ${SANS}`,
    ...style,
  };
  if (url && !broken) {
    return (
      <span aria-hidden="true" style={box}>
        <img src={url} alt="" loading="lazy" onError={() => setBroken(true)}
             style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
      </span>
    );
  }
  return <span aria-hidden="true" style={box}>{initialsOf(name)}</span>;
}
