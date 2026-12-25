import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bestSize, cloudSize, creditCost, FEATURES, MAX_USD_PER_CREDIT, netUsd, PLANS, TOPUPS,
} from '../supabase/functions/_shared/pricing.ts';

test('no feature costs us more per credit than the limit', () => {
  for (const [id, f] of Object.entries(FEATURES)) assert.ok(f.usd / f.credits <= MAX_USD_PER_CREDIT, `${id}: $${(f.usd / f.credits).toFixed(4)} per credit`);
});

test('every plan and pack earns money even if every credit costs us the limit', () => {
  for (const [tier, plan] of Object.entries(PLANS)) {
    const fees = { subscription: true, international: true };
    for (const [name, income] of [['monthly', netUsd(plan.monthlyUsd, fees)], ['annual', netUsd(plan.annualUsd, fees) / 12]]) {
      const cost = plan.monthlyCredits * MAX_USD_PER_CREDIT;
      assert.ok(cost < income, `${tier} ${name}: cost ${cost.toFixed(2)}, income ${income.toFixed(2)}`);
    }
  }
  for (const [pack, t] of Object.entries(TOPUPS)) assert.ok(t.credits * MAX_USD_PER_CREDIT < netUsd(t.usd, { subscription: false, international: true }), pack);
});

test('length-based prices round up and respect the minimum', () => {
  assert.equal(creditCost('lipsync', 0.4), 12);
  assert.equal(creditCost('lipsync', 5), 30);
  assert.equal(creditCost('lipsync', 5.01), 36);
  assert.equal(creditCost('voice', 151 / 150), 2);
});

test('best quality is two megapixels in every shape', () => {
  for (const [w, h] of [[768, 432], [856, 360], [768, 576], [512, 512], [432, 768], [1536, 864]]) {
    const { width, height } = bestSize(w, h);
    assert.ok(width * height > 1.9e6 && width * height <= 2e6 && Math.abs(width / height - w / h) / (w / h) < 0.04, `${w}x${h} became ${width}x${height}`);
  }
});

test('panels keep their shape and stay within the size the price allows', () => {
  for (const [w, h] of [[768, 432], [432, 768], [1024, 1024], [1000, 420], [1536, 864]]) {
    for (const [large, limit] of [[false, 1e6], [true, 2e6]]) {
      const size = cloudSize(w, h, large);
      assert.ok(Math.abs(size.width / size.height - w / h) / (w / h) < 0.04, `${w}x${h} became ${size.width}x${size.height}`);
      const pixels = size.width * size.height;
      assert.ok(pixels <= limit && pixels >= 262_144, `${w}x${h}: ${pixels} pixels`);
      assert.ok(size.width % 16 === 0 && size.height % 16 === 0);
    }
  }
  assert.deepEqual(cloudSize(1920, 1080, true), { width: 1872, height: 1056 });
});
