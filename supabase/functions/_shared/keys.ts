/**
 * Where the functions find the database, and the key to it. Supabase puts both into the environment by itself.
 *
 * The old `service_role` key goes away in 2027. SUPABASE_SECRET_KEYS holds the new ones as {"default":"sb_secret_…"},
 * as soon as they were created in the dashboard (Settings → API Keys). Until then the old key is used.
 */
export function databaseAccess(env: (key: string) => string | undefined): { url: string; key: string; kind: 'new' | 'old' } {
  const own = env('SUPABASE_URL');
  const url = env('BACKEND_URL') ?? own;
  if (!url) throw new Error('SUPABASE_URL is missing');

  let keys: Record<string, unknown> = {};
  try { keys = JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}') ?? {}; } catch { /* use the old key */ }
  const secret = [keys.default, ...Object.values(keys)].find((k) => typeof k === 'string' && k.startsWith('sb_secret_')) as string | undefined;
  // The new key only fits the project the functions run in.
  if (secret && url.replace(/\/+$/, '') === own?.replace(/\/+$/, '')) return { url, key: secret, kind: 'new' };

  const old = env('SERVICE_ROLE_KEY') ?? env('SUPABASE_SERVICE_ROLE_KEY');
  if (!old) throw new Error('No key for the database');
  return { url, key: old, kind: 'old' };
}
