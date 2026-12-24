/** Keeps app versions up to 1.0.97 usable for panels, and tells them to update for the rest. */
import { CloudError } from './errors.ts';
import { requireAccount, status, submit } from './cloud.ts';
import type { Deps } from './cloud.ts';

export async function legacySubmit(b: Record<string, any>, deps: Deps, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  if (b.feature !== 'panel') throw new CloudError('update_required', 'Please update Imagginary to the latest version to use this feature', 426);
  const account = await requireAccount(b.license_key, deps);
  const size = b.payload?.image_size;
  const { generation_id } = await submit('panel', { prompt: b.payload?.prompt, width: size?.width, height: size?.height }, account, deps);
  for (let i = 0; i < 60; i++) {
    const s = await status(generation_id, account, deps);
    if (s.status === 'succeeded') return { success: true, result_url: (s.result as { url: string }).url, synchronous: true };
    if (s.status === 'failed') throw new CloudError('provider', s.error ?? 'Generation failed', 502);
    await sleep(1000);
  }
  throw new CloudError('timeout', 'The image is taking too long. Please try again.', 504);
}

export async function legacyBalance(b: Record<string, any>, deps: Deps) {
  const a = await requireAccount(b.license_key, deps);
  return {
    subscription_credits: a.subscription_credits, topup_credits: a.topup_credits,
    lora_runs_used: a.lora_runs_used, lora_runs_limit: a.lora_runs_limit, tier: a.tier, source: 'supabase',
  };
}
