// Supabase-only wiring. Everything else in this folder runs in plain Node as well.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { supabaseDb } from './db.ts';
import type { Deps } from './cloud.ts';

const env = (key: string) => Deno.env.get(key) || undefined;

export const deps: Deps = {
  db: supabaseDb(createClient(env('BACKEND_URL') ?? env('SUPABASE_URL')!, env('SERVICE_ROLE_KEY') ?? env('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  })),
  env,
  fetch,
  now: () => Date.now(),
};
