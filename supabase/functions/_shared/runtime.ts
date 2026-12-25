// Supabase-only wiring. Everything else in this folder runs in plain Node as well.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { supabaseDb } from './db.ts';
import { databaseAccess } from './keys.ts';
import type { Deps } from './cloud.ts';

const env = (key: string) => Deno.env.get(key) || undefined;

const { url, key, kind } = databaseAccess(env);
/** 'new' or 'old': says from outside whether the switch to Supabase's new keys worked. */
export const databaseKey = kind;

export const deps: Deps = {
  db: supabaseDb(createClient(url, key, { auth: { persistSession: false } })),
  env,
  fetch,
  now: () => Date.now(),
};
