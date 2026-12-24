/** Dodo Payments events. Every step is safe to repeat, because Dodo retries deliveries. */
import type { Deps } from './cloud.ts';
import { productResolver } from './dodo.ts';
import { PLANS, ROLLOVER_MONTHS, TOPUPS } from './pricing.ts';

type Data = Record<string, any>;

const OFF = new Set(['subscription.cancelled', 'subscription.expired', 'subscription.failed', 'subscription.on_hold', 'subscription.paused']);

export async function handleDodoEvent(event: { type: string; data: Data }, deps: Deps): Promise<string> {
  const { db } = deps;
  const d = event.data ?? {};
  const product = productResolver(deps.env);

  if (event.type === 'license_key.created') {
    const p = product(d.product_id);
    if (p?.kind !== 'plan') return 'not a plan key';
    const plan = PLANS[p.tier];
    await db.linkAccount({ key: d.key, tier: p.tier, loraRuns: plan.loraRuns, customerId: d.customer_id ?? null, subscriptionId: d.subscription_id ?? null, email: null });
    await db.setStatus(d.key, 'active', true);
    await db.accrue(d.key, plan.monthlyCredits, plan.loraRuns, ROLLOVER_MONTHS);
    return 'account ready';
  }

  if (event.type === 'subscription.active' || event.type === 'subscription.renewed') {
    const account = await db.findAccount({ subscription_id: d.subscription_id });
    if (!account) return 'no account yet'; // license_key.created will open it
    await db.setStatus(account.license_key, 'active', true);
    const plan = PLANS[account.tier];
    // Adds credits only if a month has passed, so this cannot double up with the daily check.
    await db.accrue(account.license_key, plan.monthlyCredits, plan.loraRuns, ROLLOVER_MONTHS);
    return 'renewed';
  }

  if (OFF.has(event.type)) {
    const account = await db.findAccount({ subscription_id: d.subscription_id });
    if (!account) return 'no account';
    await db.setStatus(account.license_key, 'inactive', true);
    return 'deactivated';
  }

  if (event.type === 'payment.succeeded') {
    let credits = 0;
    for (const item of d.product_cart ?? []) {
      const p = product(item.product_id);
      if (p?.kind === 'topup') credits += TOPUPS[p.pack].credits * Math.max(1, Number(item.quantity) || 1);
    }
    if (!credits) return 'not a top-up';
    const byKey = d.metadata?.license_key ? await db.getAccount(String(d.metadata.license_key)) : null;
    const account = byKey ?? await db.findAccount({ customer_id: d.customer?.customer_id });
    // Not an error: the buyer can still redeem the code from their receipt.
    if (!account) return 'top-up without an account';
    return (await db.addTopup(account.license_key, credits, `payment:${d.payment_id}`)) ? `added ${credits}` : 'already added';
  }

  if (event.type === 'refund.succeeded') {
    await db.reverseTopup(`payment:${d.payment_id}`);
    return 'top-up reversed';
  }

  return 'ignored';
}
