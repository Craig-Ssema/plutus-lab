import { useEffect, useRef, useState } from 'react';
import { getAccessToken, freshAccessToken } from '@/lib/labClient';
import { socSnapshot, SOC_STREAM_URL } from '@/services/securityService';

/**
 * Live SOC feed. First paint from the snapshot, then the server-sent event
 * stream (read with fetch: EventSource cannot send the Authorization header).
 * Reconnects on end (the server closes every 10 min), on network errors and on
 * 401 (with a refreshed token). `offset` = server clock - this browser's clock,
 * so the gauge can tick in server time between messages.
 */
export function useSocStream(enabled) {
  const [data, setData] = useState(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState(null);
  const [offset, setOffset] = useState(0);
  const stop = useRef(false);

  useEffect(() => {
    if (!enabled) return undefined;
    stop.current = false;
    let ctrl = null;
    let retry = null;

    const take = (d) => {
      setData(d);
      if (d && d.now) setOffset(d.now - Date.now() / 1000);
    };

    socSnapshot().then(({ data: d, error: e }) => {
      if (d) take(d);
      else if (e) setError(e.message || `HTTP ${e.status}`);
    });

    const connect = async (token, refreshed = false) => {
      if (stop.current) return;
      ctrl = new AbortController();
      try {
        const res = await fetch(SOC_STREAM_URL, {
          headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
          signal: ctrl.signal,
        });
        if (res.status === 401 && !refreshed) return connect(await freshAccessToken(), true);
        if (!res.ok || !res.body) throw new Error(`stream HTTP ${res.status}`);
        setLive(true); setError(null);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            let ev = 'message', payload = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) ev = line.slice(6).trim();
              else if (line.startsWith('data:')) payload += line.slice(5).trim();
            }
            if (ev === 'soc' && payload) { try { take(JSON.parse(payload)); } catch { /* partial */ } }
            if (ev === 'down') { try { setError(JSON.parse(payload).error); } catch { setError('mon-01 down'); } }
          }
        }
      } catch (e) {
        if (e.name === 'AbortError') return;
        setError(e.message);
      }
      setLive(false);
      if (!stop.current) retry = setTimeout(() => connect(getAccessToken()), 3000);
    };
    connect(getAccessToken());

    return () => { stop.current = true; clearTimeout(retry); if (ctrl) ctrl.abort(); };
  }, [enabled]);

  return { data, live, error, offset };
}
