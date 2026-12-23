import test from 'node:test';
import assert from 'node:assert/strict';
import { backend, ENV } from './helpers/backend.mjs';
import { wav } from './helpers/media.mjs';
import { creditCost, FEATURES, PLANS, STYLE_PANEL_MODEL, TOPUPS } from '../supabase/functions/_shared/pricing.ts';
import { cleanPrompt } from '../supabase/functions/_shared/cloud.ts';
import { legacyBalance, legacySubmit } from '../supabase/functions/_shared/legacy.ts';

const DAY = 86_400_000;
const PRO = PLANS.pro.monthlyCredits;
const STUDIO = PLANS.studio.monthlyCredits;
const CLIP = creditCost('motion');
const IMG = 'https://v3.fal.media/files/a/panel.png';
const LINE = 'https://v3.fal.media/files/a/line.wav';
const credits = (b, key = 'PRO') => { const a = b.db.accounts.get(key); return a.subscription_credits + a.topup_credits; };
const code = (expected) => (e) => { assert.equal(e.code, expected, e.message); return true; };
const withMedia = (seconds) => {
  const b = backend();
  b.provider.files.set('/files/a/line.wav', wav(seconds));
  return b;
};

const PARAMS = {
  panel: { prompt: 'a cat', width: 768, height: 432 },
  character_panel: { prompt: 'a cat', width: 768, height: 432, reference_urls: [IMG, IMG] },
  inpaint: { prompt: 'a hat', image_url: IMG, mask_url: IMG },
  pose: { prompt: '', image_url: IMG, pose_url: IMG },
  motion: { prompt: 'walks', image_url: IMG },
  motion_premium: { prompt: 'walks', image_url: IMG },
  motion_transfer: { prompt: '', image_url: IMG, video_url: LINE },
  lipsync: { image_url: IMG, audio_url: LINE },
  lora: { data_url: 'https://v3.fal.media/files/a/training.zip', trigger_word: 'MYSTYLE_AB12' },
};
const COST = { panel: 1, character_panel: 1, inpaint: 2, pose: 2, motion: 23, motion_premium: 40, motion_transfer: 24, lipsync: 24, lora: 250 };

test('every feature sends a request its provider accepts, and charges the advertised price', async () => {
  assert.deepEqual([...Object.keys(PARAMS), 'voice'].sort(), Object.keys(FEATURES).sort());
  for (const [feature, params] of Object.entries(PARAMS)) {
    const b = withMedia(3.2);
    const r = await b.call('submit', 'STUDIO', { feature, params }); // the stand-in checks Fal's published schema
    assert.equal(r.cost, COST[feature], feature);
    assert.equal(credits(b, 'STUDIO'), STUDIO - COST[feature], feature);
    const s = await b.call('status', 'STUDIO', { generation_id: r.generation_id });
    assert.equal(s.status, 'succeeded', `${feature}: ${s.error}`);
    assert.match(s.result.url, /^https:\/\/v3\.fal\.media\/result\//);
    assert.equal(credits(b, 'STUDIO'), STUDIO - COST[feature]);
  }
});

test('a panel in a trained style uses the style model', async () => {
  const b = backend();
  await b.call('submit', 'STUDIO', { feature: 'panel', params: { ...PARAMS.panel, width: 1920, height: 1080, lora_url: 'https://v3.fal.media/result/style.safetensors', lora_scale: 9 } });
  const [job] = b.provider.jobs.values();
  assert.equal(job.model, STYLE_PANEL_MODEL);
  assert.deepEqual(job.input.image_size, { width: 1280, height: 720 }); // this model is billed per megapixel
  assert.equal(job.input.loras[0].scale, 2);
});

test('trained styles are stored for good, other results are not', async () => {
  const b = backend();
  const kept = () => b.provider.requests.filter((r) => r.headers.has('x-fal-object-lifecycle-preference')).length;
  await b.call('submit', 'STUDIO', { feature: 'panel', params: PARAMS.panel });
  assert.equal(kept(), 0);
  await b.call('submit', 'STUDIO', { feature: 'lora', params: PARAMS.lora });
  assert.equal(kept(), 1);
});

test('a failed job gives the credits back exactly once', async () => {
  const b = backend();
  b.provider.fail[FEATURES.motion.model] = 'out of memory';
  const { generation_id } = await b.call('submit', 'PRO', { feature: 'motion', params: PARAMS.motion });
  assert.equal(credits(b), PRO - CLIP);
  for (let i = 0; i < 3; i++) {
    const s = await b.call('status', 'PRO', { generation_id });
    assert.deepEqual([s.status, s.error, s.refunded], ['failed', 'out of memory', true]);
    assert.equal(credits(b), PRO);
  }
});

test('a refused request costs nothing', async () => {
  const b = backend();
  await assert.rejects(b.call('submit', 'PRO', { feature: 'panel', params: { prompt: '  ' } }), code('bad_request'));
  for (const image_url of ['https://evil.example/x.png', 'https://notfal.media/x.png', 'http://v3.fal.media/x.png', 'file:///etc/passwd']) {
    await assert.rejects(b.call('submit', 'PRO', { feature: 'motion', params: { ...PARAMS.motion, image_url } }), code('bad_request'));
  }
  b.provider.down = true;
  await assert.rejects(b.call('submit', 'PRO', { feature: 'panel', params: PARAMS.panel }));
  assert.equal(credits(b), PRO);
});

test('canceling gives credits back only while the job is still waiting', async () => {
  const b = backend();
  b.provider.stuck = true;
  const waiting = await b.call('submit', 'PRO', { feature: 'motion', params: PARAMS.motion });
  assert.equal((await b.call('cancel', 'PRO', { generation_id: waiting.generation_id })).refunded, true);
  assert.equal((await b.call('cancel', 'PRO', { generation_id: waiting.generation_id })).refunded, false);
  assert.equal(credits(b), PRO);
  b.provider.stuck = false;
  const running = await b.call('submit', 'PRO', { feature: 'motion', params: PARAMS.motion });
  assert.equal((await b.call('cancel', 'PRO', { generation_id: running.generation_id })).refunded, false);
  assert.equal(credits(b), PRO - CLIP);
});

test('length is measured on the server', async () => {
  const b = withMedia(61);
  await assert.rejects(b.call('submit', 'PRO', { feature: 'lipsync', params: { ...PARAMS.lipsync, seconds: 1 } }), code('too_long'));
  b.provider.files.set('/files/a/line.wav', Buffer.from('not audio'));
  await assert.rejects(b.call('submit', 'PRO', { feature: 'lipsync', params: PARAMS.lipsync }), code('bad_media'));
  assert.equal(credits(b), PRO);
});

test('no account can see or cancel the job of another', async () => {
  const b = backend();
  const { generation_id } = await b.call('submit', 'PRO', { feature: 'panel', params: PARAMS.panel });
  await assert.rejects(b.call('status', 'STUDIO', { generation_id }), code('not_found'));
  await assert.rejects(b.call('cancel', 'STUDIO', { generation_id }), code('not_found'));
});

test('credits run out with a clear message', async () => {
  const b = backend();
  await b.call('activate');
  b.db.accounts.get('PRO').subscription_credits = 5;
  await assert.rejects(b.call('submit', 'PRO', { feature: 'motion', params: PARAMS.motion }), (e) => e.code === 'insufficient_credits' && e.message.includes(`needs ${CLIP} credits and you have 5`));
});

test('monthly credits arrive each month and roll over up to two months', async () => {
  const b = backend();
  await b.call('submit', 'PRO', { feature: 'motion', params: PARAMS.motion });
  await b.call('balance');
  assert.equal(credits(b), PRO - CLIP);
  b.clock.now += 32 * DAY;
  await b.call('balance');
  assert.equal(credits(b), 2 * PRO - CLIP);
  b.clock.now += 32 * DAY;
  await b.call('balance');
  assert.equal(credits(b), 2 * PRO);
});

test('a lapsed plan earns nothing for the months it was off', async () => {
  const b = backend();
  await b.call('activate');
  b.db.accounts.get('PRO').subscription_credits = 0;
  b.provider.licenses[0].status = 'expired';
  b.clock.now += 40 * DAY;
  await assert.rejects(b.call('balance'), code('license_inactive'));
  b.clock.now += 60 * DAY;
  b.provider.licenses[0].status = 'active';
  await b.call('balance');
  assert.equal(credits(b), PRO);
});

test('a payment provider outage does not lock customers out for a week', async () => {
  const b = backend();
  await b.call('activate');
  const { fetch } = b.deps;
  b.deps.fetch = async (url, init) => { if (String(url).includes('dodopayments')) throw new TypeError('down'); return fetch(url, init); };
  b.clock.now += 3 * DAY;
  await b.call('balance');
  b.clock.now += 5 * DAY;
  await assert.rejects(b.call('balance'), code('license_check'));
});

test('unknown keys and top-up codes cannot be used as a license', async () => {
  const b = backend();
  await assert.rejects(b.call('activate', 'NOPE'), code('license_inactive'));
  await assert.rejects(b.call('activate', ''), code('no_license'));
  await assert.rejects(b.call('activate', 'PACK'), (e) => e.code === 'license_unknown' && /top-up code/.test(e.message));
});

test('a top-up code works once and is spent after the monthly credits', async () => {
  const b = backend();
  await b.call('activate');
  assert.equal((await b.call('redeem_topup', 'PRO', { code: 'PACK' })).credits, TOPUPS.standard.credits);
  await assert.rejects(b.call('redeem_topup', 'PRO', { code: 'PACK' }), code('already_used'));
  await assert.rejects(b.call('redeem_topup', 'PRO', { code: 'STUDIO' }), code('bad_code'));
  b.db.accounts.get('PRO').subscription_credits = 10;
  await b.call('submit', 'PRO', { feature: 'motion', params: PARAMS.motion });
  const a = b.db.accounts.get('PRO');
  assert.deepEqual([a.subscription_credits, a.topup_credits], [0, TOPUPS.standard.credits - (CLIP - 10)]);
});

test('a Studio key gets Studio credits; Studio features are refused on Pro; trainings are limited', async () => {
  const b = backend();
  const { balance } = await b.call('activate', 'STUDIO');
  assert.deepEqual([balance.tier, balance.subscription_credits, balance.lora_runs_limit], ['studio', STUDIO, 5]);
  await assert.rejects(b.call('submit', 'PRO', { feature: 'lora', params: PARAMS.lora }), code('studio_only'));
  await assert.rejects(b.call('clone_voice', 'PRO', { name: 'x', audio_url: IMG }), code('studio_only'));
  for (let i = 0; i < 5; i++) await b.call('submit', 'STUDIO', { feature: 'lora', params: PARAMS.lora });
  await assert.rejects(b.call('submit', 'STUDIO', { feature: 'lora', params: PARAMS.lora }), code('lora_limit'));
});

test('cloned voices: make one, speak, and refund when the service fails', async () => {
  const b = withMedia(5);
  assert.equal((await b.call('clone_voice', 'STUDIO', { name: 'Ana', audio_url: LINE, language: 'es' })).voice_id, 'voice-123');
  assert.equal(b.provider.requests.at(-1).body.get('language'), 'es');
  const r = await b.call('speak', 'STUDIO', { voice_id: 'voice-123', text: 'x'.repeat(301), language: 'es' });
  assert.equal(credits(b, 'STUDIO'), STUDIO - creditCost('voice', 301 / 150));
  assert.ok(r.audio_base64.length > 1000);
  const { fetch } = b.deps;
  b.deps.fetch = async (u, i) => (String(u).includes('cartesia') ? new Response('no', { status: 500 }) : fetch(u, i));
  await assert.rejects(b.call('speak', 'STUDIO', { voice_id: 'voice-123', text: 'hello' }), code('provider'));
  assert.equal(credits(b, 'STUDIO'), STUDIO - 3);
});

test('jobs left open are settled the next time the app starts', async () => {
  const b = backend();
  await b.call('activate');
  await b.db.reserve('PRO', 'motion', CLIP, 'x'); // the server stopped before it reached Fal
  b.provider.fail[FEATURES.panel.model] = 'broken';
  await b.call('submit', 'PRO', { feature: 'panel', params: PARAMS.panel }); // failed after the app was closed
  assert.equal(credits(b), PRO - CLIP - 1);
  b.clock.now += 11 * 60_000;
  assert.equal((await b.call('balance')).balance.subscription_credits, PRO);
});

test('reading scripts and videos is free but limited per day', async () => {
  const b = backend();
  b.provider.parse = () => '{"shots":[]}';
  assert.equal((await b.call('parse', 'PRO', { kind: 'screenplay', system_prompt: 's', text: 't' })).content, '{"shots":[]}');
  const describe = () => b.call('describe_motion', 'PRO', { frames: ['AAAA'], prompt: 'p' });
  assert.equal((await describe()).description, 'The person raises the right arm.');
  assert.equal(credits(b), PRO);
  for (let i = 0; i < 59; i++) await describe();
  await assert.rejects(describe(), code('daily_limit'));
});

test('a missing provider key gives a clear error and costs nothing', async () => {
  const b = backend({ env: { ...ENV, FAL_API_KEY: '' } });
  await assert.rejects(b.call('submit', 'PRO', { feature: 'panel', params: PARAMS.panel }), code('not_configured'));
  assert.equal(credits(b), PRO);
});

test('app versions up to 1.0.97 can still draw panels', async () => {
  const b = backend();
  const r = await legacySubmit({ license_key: 'PRO', feature: 'panel', payload: { prompt: 'a cat', image_size: { width: 768, height: 432 } } }, b.deps, async () => {});
  assert.equal(r.success, true);
  assert.equal((await legacyBalance({ license_key: 'PRO' }, b.deps)).subscription_credits, PRO - 1);
  await assert.rejects(legacySubmit({ license_key: 'PRO', feature: 'motion' }, b.deps), code('update_required'));
});

test('prompt weights for local models are not sent to the cloud', () => {
  assert.equal(cleanPrompt('(a tall man:1.4), , rain,  (night:1.2)'), 'a tall man, rain, night');
});
