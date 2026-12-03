// Chooses the backend: VITE_BACKEND=lab uses the Plutus API (labClient.js),
// anything else uses the original Supabase project. Set at build time.

﻿// Data layer switch.
// Keeps the managed-Supabase Plutus as a working reference implementation, so this file chooses a
// backend rather than replacing one.
import { createClient } from '@supabase/supabase-js';
import { supabase as labClient } from '@/lib/labClient';

const useLab = (import.meta.env?.VITE_BACKEND || '').toLowerCase() === 'lab';

function makeSupabaseClient() {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  return createClient(url, anonKey);
}

// Say which one is live. A data layer that switches silently is how you
// spend an hour debugging the wrong database.
console.info(`[plutus] backend: ${useLab ? 'LAB (own API)' : 'SUPABASE (managed)'}`);

export const supabase = useLab ? labClient : makeSupabaseClient();
export default supabase;
