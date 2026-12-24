import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { backend, PRO_PRODUCT, STUDIO_PRODUCT } from './helpers/backend.mjs';
import { handleDodoEvent } from '../supabase/functions/_shared/webhook.ts';
import { verifyWebhook } from '../supabase/functions/_shared/dodo.ts';
import { PLANS, TOPUPS } from '../supabase/functions/_shared/pricing.ts';

const account = (b, key) => b.db.accounts.get(key);
const newKey = (key, product_id, sub, cus) => ({ type: 'license_key.created', data: { key, product_id, customer_id: cus, subscription_id: sub } });

test('a new purchase opens the account, and repeats change nothing', async () => {
  const b = backend();
  for (let i = 0; i < 3; i++) await handleDodoEvent(newKey('NEW', PRO_PRODUCT, 'sub_1', 'cus_1'), b.deps);
  await handleDodoEvent({ type: 'subscription.active', data: { subscription_id: 'sub_1' } }, b.deps);
  assert.deepEqual([account(b, 'NEW').tier, account(b, 'NEW').subscription_credits], ['pro', PLANS.pro.monthlyCredits]);
});

test('a renewal adds one month', async () => {
  const b = backend();
  await handleDodoEvent(newKey('NEW', PRO_PRODUCT, 'sub_1', 'cus_1'), b.deps);
  b.clock.now += 31 * 86_400_000;
  for (let i = 0; i < 2; i++) await handleDodoEvent({ type: 'subscription.renewed', data: { subscription_id: 'sub_1' } }, b.deps);
  assert.equal(account(b, 'NEW').subscription_credits, 2 * PLANS.pro.monthlyCredits);
});

test('a top-up is added once, whether it comes from the webhook or a code', async () => {
  const b = backend();
  await handleDodoEvent(newKey('NEW', PRO_PRODUCT, 'sub_1', 'cus_PACK'), b.deps);
  const paid = { type: 'payment.succeeded', data: { payment_id: 'pay_PACK', customer: { customer_id: 'cus_PACK' }, product_cart: [{ product_id: 'pdt_standard1', quantity: 1 }] } };
  assert.equal(await handleDodoEvent(paid, b.deps), `added ${TOPUPS.standard.credits}`);
  assert.equal(await handleDodoEvent(paid, b.deps), 'already added');
  await assert.rejects(b.call('redeem_topup', 'NEW', { code: 'PACK' }), (e) => e.code === 'already_used');
  for (let i = 0; i < 2; i++) await handleDodoEvent({ type: 'refund.succeeded', data: { payment_id: 'pay_PACK' } }, b.deps);
  assert.equal(account(b, 'NEW').topup_credits, 0);
});

test('bought credits follow the customer to a new plan', async () => {
  const b = backend();
  await handleDodoEvent(newKey('OLD', PRO_PRODUCT, 'sub_1', 'cus_1'), b.deps);
  await b.db.addTopup('OLD', 950, 'payment:1');
  await handleDodoEvent({ type: 'subscription.cancelled', data: { subscription_id: 'sub_1' } }, b.deps);
  assert.equal(account(b, 'OLD').status, 'inactive');
  await handleDodoEvent(newKey('NEXT', STUDIO_PRODUCT, 'sub_2', 'cus_1'), b.deps);
  assert.deepEqual([account(b, 'OLD').topup_credits, account(b, 'NEXT').topup_credits, account(b, 'NEXT').subscription_credits], [0, 950, PLANS.studio.monthlyCredits]);
});

test('only correctly signed, recent webhooks are accepted', async () => {
  const secret = `whsec_${Buffer.from('test-secret').toString('base64')}`;
  const now = Date.now();
  const ts = String(Math.floor(now / 1000));
  const body = '{"type":"x"}';
  const good = `v1,${createHmac('sha256', 'test-secret').update(`m1.${ts}.${body}`).digest('base64')}`;
  const headers = (extra = {}) => new Headers({ 'webhook-id': 'm1', 'webhook-timestamp': ts, 'webhook-signature': `v1,AAAA ${good}`, ...extra });
  assert.equal(await verifyWebhook(secret, headers(), body, now), true);
  assert.equal(await verifyWebhook(secret, headers(), '{"type":"y"}', now), false);
  assert.equal(await verifyWebhook(secret, headers({ 'webhook-id': 'm2' }), body, now), false);
  assert.equal(await verifyWebhook(secret, headers(), body, now + 10 * 60_000), false);
  assert.equal(await verifyWebhook('', headers(), body, now), false);
});
