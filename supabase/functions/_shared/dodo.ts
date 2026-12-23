import { PLAN_PRODUCTS, TOPUPS } from './pricing.ts';
import type { PaidTier, TopupPack } from './pricing.ts';

export interface LicenseRecord {
  id: string;
  key: string;
  status: 'active' | 'expired' | 'disabled';
  product_id: string;
  customer_id: string | null;
  subscription_id: string | null;
  payment_id: string | null;
  expires_at: string | null;
}

export type Product = { kind: 'plan'; tier: PaidTier } | { kind: 'topup'; pack: TopupPack } | null;

/** Product IDs may be given as plain IDs or as checkout links; both contain `pdt_…`. */
function ids(...values: (string | undefined)[]): string[] {
  return values.flatMap((v) => v?.match(/pdt_[A-Za-z0-9]+/g) ?? []);
}

export function productResolver(env: (k: string) => string | undefined) {
  const plans: Record<PaidTier, string[]> = {
    pro:    [...PLAN_PRODUCTS.pro,    ...ids(env('DODO_PRO_CHECKOUT_URL'),    env('DODO_PRO_ANNUAL_CHECKOUT_URL'))],
    studio: [...PLAN_PRODUCTS.studio, ...ids(env('DODO_STUDIO_CHECKOUT_URL'), env('DODO_STUDIO_ANNUAL_CHECKOUT_URL'))],
  };
  const packs: Record<TopupPack, string[]> = {
    starter:  ids(env('DODO_STARTER_CREDITS_URL')),
    standard: ids(env('DODO_STANDARD_CREDITS_URL')),
    power:    ids(env('DODO_POWER_CREDITS_URL')),
  };
  return (productId: string): Product => {
    for (const tier of ['studio', 'pro'] as const) if (plans[tier].includes(productId)) return { kind: 'plan', tier };
    for (const pack of Object.keys(TOPUPS) as TopupPack[]) if (packs[pack].includes(productId)) return { kind: 'topup', pack };
    return null;
  };
}

export function dodoClient(apiKey: string, base: string, fetchFn: typeof fetch) {
  const get = async (path: string) => {
    const r = await fetchFn(`${base}${path}`, { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!r.ok) throw new Error(`Dodo ${path.split('?')[0]} failed: ${r.status}`);
    return await r.json();
  };
  return {
    /** Public check: is the key active right now? Throws when Dodo cannot be reached. */
    async isValid(key: string): Promise<boolean> {
      const r = await fetchFn(`${base}/licenses/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ license_key: key }),
      });
      if (r.status === 404 || r.status === 403 || r.status === 422) return false;
      if (!r.ok) throw new Error(`Dodo validate failed: ${r.status}`);
      return (await r.json()).valid === true;
    },
    /**
     * Full record for a key. Dodo has no "find by key" filter, so this walks the list.
     * It only runs the first time a key is seen; webhooks register new keys directly.
     */
    async findKey(key: string): Promise<LicenseRecord | null> {
      for (let page = 0; page < 50; page++) {
        const { items = [] } = await get(`/license_keys?page_size=100&page_number=${page}`);
        const hit = items.find((i: LicenseRecord) => i.key === key);
        if (hit) return hit;
        if (items.length < 100) return null;
      }
      return null;
    },
    async customerEmail(id: string | null): Promise<string | null> {
      if (!id) return null;
      try { return (await get(`/customers/${encodeURIComponent(id)}`)).email ?? null; } catch { return null; }
    },
  };
}

/** Standard Webhooks signature check (HMAC-SHA256, 5-minute window). */
export async function verifyWebhook(secret: string, headers: Headers, body: string, nowMs: number): Promise<boolean> {
  const id = headers.get('webhook-id');
  const ts = headers.get('webhook-timestamp');
  const sigs = headers.get('webhook-signature');
  if (!secret || !id || !ts || !sigs) return false;
  if (!(Math.abs(nowMs / 1000 - Number(ts)) <= 300)) return false;
  let raw: Uint8Array;
  try { raw = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), (c) => c.charCodeAt(0)); } catch { return false; }
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const data = new TextEncoder().encode(`${id}.${ts}.${body}`);
  for (const part of sigs.split(' ')) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) continue;
    try {
      const bytes = Uint8Array.from(atob(sig), (c) => c.charCodeAt(0));
      if (await crypto.subtle.verify('HMAC', key, bytes as BufferSource, data as BufferSource)) return true;
    } catch { /* malformed signature: try the next one */ }
  }
  return false;
}
