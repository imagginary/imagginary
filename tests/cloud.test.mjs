import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { backend, ENV } from './helpers/backend.mjs';
import { wav } from './helpers/media.mjs';
import { BEST_PANEL_MODEL, creditCost, FEATURES, PLANS, STYLE_PANEL_MODEL, TOPUPS } from '../supabase/functions/_shared/pricing.ts';
import { cleanPrompt, withoutSheetWords } from '../supabase/functions/_shared/cloud.ts';
import { legacyBalance, legacySubmit } from '../supabase/functions/_shared/legacy.ts';

const rules = readFileSync(new URL('../src/data/ContentRules.ts', import.meta.url), 'utf8');
const { refusedForContent } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(rules))}`);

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
  best_panel: { prompt: 'a cat', width: 768, height: 432, reference_urls: [IMG], earlier_panels: [{ url: IMG, same_place: true }] },
  inpaint: { prompt: 'a hat', image_url: IMG, marked_url: IMG },
  pose: { prompt: '', image_url: IMG, pose_url: IMG },
  motion: { prompt: 'walks', image_url: IMG },
  motion_premium: { prompt: 'walks', image_url: IMG },
  motion_transfer: { prompt: '', image_url: IMG, video_url: LINE },
  lipsync: { image_url: IMG, audio_url: LINE },
  lora: { data_url: 'https://v3.fal.media/files/a/training.zip', trigger_word: 'MYSTYLE_AB12' },
};
const COST = { panel: 1, character_panel: 1, best_panel: 4, inpaint: 2, pose: 2, motion: 23, motion_premium: 40, motion_transfer: 28, lipsync: 24, lora: 250 };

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

test('a pose for two people asks for both of them, at the same price', async () => {
  const b = backend();
  const ask = async (people) => {
    const { cost } = await b.call('submit', 'PRO', { feature: 'pose', params: { ...PARAMS.pose, prompt: 'They shake hands', people } });
    assert.equal(cost, COST.pose);
    return [...b.provider.jobs.values()].at(-1).input.prompt;
  };
  assert.match(await ask(2), /two characters.*left skeleton.*do not mix them up.*They shake hands/s);
  assert.match(await ask(1), /its main character/);
  assert.match(await ask(undefined), /its main character/);
});

test('a panel in a trained style uses the style model', async () => {
  const b = backend();
  await b.call('submit', 'STUDIO', { feature: 'panel', params: { ...PARAMS.panel, width: 1920, height: 1080, lora_url: 'https://v3.fal.media/result/style.safetensors', lora_scale: 9 } });
  const [job] = b.provider.jobs.values();
  assert.equal(job.model, STYLE_PANEL_MODEL);
  assert.deepEqual(job.input.image_size, { width: 1280, height: 720 }); // this model is billed per megapixel
  assert.equal(job.input.loras[0].scale, 2);
});

test('a picture is one clean scene, not a storyboard sheet with captions', async () => {
  const styles = readFileSync(new URL('../src/data/StyleVault.ts', import.meta.url), 'utf8');
  const suffixes = [...styles.matchAll(/promptSuffix:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(suffixes.length, 9);
  for (const style of suffixes) {
    const words = 'A storyboard artist pins a panel to the wall, at night';
    // The new app ends the user's words with a sentence; versions up to 1.0.97 send one comma list.
    for (const prompt of [`${words}. Style: ${style}.`, `(${words}:1.4), ${style}`]) {
      const b = backend();
      for (const feature of ['panel', 'character_panel']) await b.call('submit', 'PRO', { feature, params: { ...PARAMS[feature], prompt } });
      for (const { input } of b.provider.jobs.values()) {
        assert.ok(input.prompt.includes(words), input.prompt); // the user's own words stay as they are
        assert.doesNotMatch(input.prompt.replace(words, ''), /storyboard|graphic novel panel|sequential art/i);
        assert.match(input.prompt, /Do not add captions/);
        assert.doesNotMatch(input.prompt, /,\s*[,.]|: ,|\.\./);
      }
    }
  }
  const b = backend();
  await b.call('submit', 'PRO', { feature: 'panel', params: { ...PARAMS.panel, prompt: 'Dutch angle. A nurse runs' } });
  assert.match([...b.provider.jobs.values()][0].input.prompt, /^Tilted camera angle\. A nurse runs\./i); // the word "Dutch" gave Dutch signs
  assert.equal(withoutSheetWords('a hat, ink sketch, professional storyboard, bold lines, film storyboard panel'), 'a hat, ink sketch, bold lines');
});

test('only the style makes a picture black and white', async () => {
  const draw = async (prompt) => { const b = backend(); await b.call('submit', 'PRO', { feature: 'panel', params: { ...PARAMS.panel, prompt } }); return [...b.provider.jobs.values()][0].input.prompt; };
  const grey = /The whole picture is black, white and grey only/;
  assert.doesNotMatch(await draw('A black and white cat on a red sofa. Style: realistic colour film still.'), grey);
  assert.match(await draw('A red suitcase. Style: ink sketch, black and white.'), grey);
  assert.match(await draw('(a red suitcase:1.4), ink sketch, black and white'), grey); // versions up to 1.0.97
});

test('new projects start in colour', () => {
  const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const style = read('App.tsx').match(/DEFAULT_STYLE: StyleProfile = (\w+);/)[1];
  assert.match(read('components/WelcomeFlow.tsx'), new RegExp(`'film':\\s+${style},`));
  const words = read('data/StyleVault.ts').split(`const ${style}:`)[1].match(/promptSuffix:\s*'([^']+)'/)[1];
  assert.match(words, /colour/);
  assert.doesNotMatch(words, /black and white/);
});

test('characters in a trained style are redrawn on top of the finished drawing', async () => {
  const b = backend();
  await b.call('submit', 'STUDIO', { feature: 'character_panel', params: { ...PARAMS.character_panel, scene_url: `${IMG}?scene` } });
  const { input } = [...b.provider.jobs.values()][0];
  assert.deepEqual(input.image_urls, [`${IMG}?scene`, IMG, IMG]);
  assert.match(input.prompt, /^Image 1 is a finished drawing\. Images 2 to 3 are reference pictures/);
});

test('the next panel of a scene is drawn with the finished ones in view', async () => {
  const b = backend(), at = (n) => `${IMG}?${n}`;
  const draw = async (params) => { await b.call('submit', 'PRO', { feature: 'character_panel', params: { prompt: 'Maya turns to the door', width: 1280, height: 720, ...params } }); return [...b.provider.jobs.values()].at(-1).input; };
  const earlier_panels = [{ url: at(1), same_place: true }, { url: at(2), same_place: false }, { url: at(3), same_place: true }];
  const alone = await draw({ earlier_panels });
  assert.deepEqual(alone.image_urls, [at(1), at(2), at(3)]);
  assert.match(alone.prompt, /In images 1, 2 and 3 you see finished panels.*The place is the one in images 1 and 3.*in image 2 is a different place.*The new panel: Maya turns to the door\./);
  assert.equal(credits(b), PRO - 1); // the same price as any panel
  assert.doesNotMatch(alone.prompt, /black, white and grey/);
  assert.match((await draw({ earlier_panels, prompt: 'Maya: navy blue sweatshirt. Style: ink, black and white' })).prompt, /Style: ink, black and white\. The whole picture is black, white and grey only/);
  const both = await draw({ earlier_panels, reference_urls: [at('a'), at('b'), at('c')] });
  assert.deepEqual(both.image_urls, [at('a'), at('b'), at('c'), at(1), at(2)]); // five at most, characters first
  assert.match(both.prompt, /^In images 1, 2 and 3 you see reference pictures.*In images 4 and 5 you see finished panels/);
  await assert.rejects(draw({ earlier_panels: [{ url: 'https://example.com/x.png' }] }), /uploaded file/);
  await assert.rejects(draw({}), /character image/);
});

test('best quality uses the stronger model, with the same words and pictures and one price', async () => {
  const b = backend(), at = (n) => `${IMG}?${n}`, words = 'Medium shot: Maya turns to the door. Style: ink, black and white.';
  const draw = async (feature, params = {}) => {
    const { cost } = await b.call('submit', 'PRO', { feature, params: { prompt: words, width: 768, height: 432, ...params } });
    return { ...[...b.provider.jobs.values()].at(-1), cost };
  };
  const alone = await draw('best_panel');
  assert.equal(alone.model, BEST_PANEL_MODEL);
  assert.equal(alone.input.image_urls, undefined);
  assert.deepEqual(alone.input.image_size, { width: 1872, height: 1056 });

  const pictures = { reference_urls: [at('a'), at('b'), at('c')], earlier_panels: [1, 2, 3].map((n) => ({ url: at(n), same_place: true })) };
  const scene = await draw('best_panel', pictures);
  assert.equal(scene.model, FEATURES.best_panel.model);
  assert.deepEqual(scene.input.image_urls, [at('a'), at('b'), at('c'), at(1)]); // four at most, because each one costs money
  for (const job of [alone, scene]) {
    assert.equal(job.cost, 4);
    assert.equal(job.input.quality, 'medium'); // anything above costs more than the credits bring in
    assert.match(job.input.prompt, /black, white and grey only/);
    assert.doesNotMatch(job.input.prompt, /Place the camera close/);
  }
  const standard = await draw('character_panel', { ...pictures, earlier_panels: pictures.earlier_panels.slice(0, 1) });
  assert.ok(standard.input.prompt.startsWith(scene.input.prompt), 'only the framing differs');
  assert.match(standard.input.prompt, /Place the camera close/);
});

test('the standard model comes close, unless the shot wants distance', async () => {
  const dictionary = readFileSync(new URL('../src/data/FilmLanguageDictionary.ts', import.meta.url), 'utf8');
  const types = [...dictionary.matchAll(/term: '([^']+)',[^}]*?category: 'shot-type'/g)].map((m) => m[1]);
  const close = async (prompt, feature = 'panel') => { const b = backend(); await b.call('submit', 'PRO', { feature, params: { ...PARAMS[feature], prompt } }); return /Place the camera close/.test([...b.provider.jobs.values()][0].input.prompt); };
  const far = [];
  for (const type of types) if (!await close(`Leo waits. These settings take priority: shot type: ${type}.`)) far.push(type);
  assert.ok(types.length > 12 && far.includes('wide shot') && far.includes('extreme wide shot'), far.join(', '));
  for (const type of ['medium shot', 'close-up', 'two-shot', 'insert shot']) assert.ok(types.includes(type) && !far.includes(type), type);
  assert.equal(await close('Full-body reference drawing of one film character: a tall man'), false); // character portraits
  assert.equal(await close('Far away a dog barks at Leo'), false);
  assert.equal(await close('Leo runs. Leo: long coat, wide eyes', 'character_panel'), true);
});

test('a region edit sends the picture and its marked copy, with the words of the user', async () => {
  const b = backend();
  await b.call('submit', 'PRO', { feature: 'inpaint', params: { prompt: 'a black dog on the road', image_url: IMG, marked_url: `${IMG}?marked` } });
  const { input } = [...b.provider.jobs.values()][0];
  assert.deepEqual(input.image_urls, [IMG, `${IMG}?marked`]);
  assert.match(input.prompt, /change only what is inside that area: a black dog on the road\./);
});

test('our server stores nothing of what a customer creates, as the privacy page says', async (t) => {
  const log = [];
  for (const kind of ['log', 'warn', 'error']) t.mock.method(console, kind, (...args) => log.push(args.map(String).join(' ')));
  const b = backend(), secret = 'zebra in the kitchen', { fetch } = b.deps;
  const stored = () => JSON.stringify([[...b.db.accounts.values()], [...b.db.generations.values()], [...b.db.topups]]) + log.join();
  await b.call('parse', 'PRO', { kind: 'screenplay', system_prompt: 's', text: secret });
  const { generation_id } = await b.call('submit', 'PRO', { feature: 'panel', params: { ...PARAMS.panel, prompt: secret } });
  await b.call('status', 'PRO', { generation_id });
  // An error reply can repeat what was sent.
  b.deps.fetch = async (u, i) => (String(u).startsWith('https://queue.fal.run') ? Response.json({ detail: [{ type: 'odd', input: { prompt: secret } }] }, { status: 422 }) : fetch(u, i));
  await assert.rejects(b.call('submit', 'PRO', { feature: 'panel', params: { ...PARAMS.panel, prompt: secret } }), /refused the request/);
  assert.equal(b.db.generations.size, 2);
  assert.ok(!stored().includes('zebra'), stored());
});

test('providers keep nothing longer than needed: only trained styles stay', async () => {
  const b = backend();
  const sent = () => b.provider.requests.at(-1);
  const seconds = (header) => JSON.parse(sent().headers.get(header)).expiration_duration_seconds;
  await b.call('upload_url', 'STUDIO', { content_type: 'image/png', file_name: 'x.png' });
  assert.equal(seconds('x-fal-object-lifecycle'), 86_400);
  await b.call('submit', 'STUDIO', { feature: 'panel', params: PARAMS.panel });
  assert.deepEqual([seconds('x-fal-object-lifecycle-preference'), sent().headers.get('x-fal-store-io')], [86_400, '0']);
  await b.call('submit', 'STUDIO', { feature: 'lora', params: PARAMS.lora });
  assert.deepEqual([seconds('x-fal-object-lifecycle-preference'), sent().headers.get('x-fal-store-io')], [null, null]);
  for (const kind of ['screenplay', 'shot']) {
    await b.call('parse', 'STUDIO', { kind, system_prompt: 's', text: 't' });
    assert.equal(sent().body.store, false);
  }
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

test('script reading asks a second model when the first is busy or silent, and says so when a scene is too long', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const b = backend(), { fetch } = b.deps;
  const read = (kind) => b.call('parse', 'PRO', { kind, system_prompt: 's', text: 't' });
  const google = (answers) => {
    const asked = [];
    b.deps.fetch = async (u, i) => {
      const model = /models\/([^:]+):/.exec(String(u))?.[1];
      if (!model) return fetch(u, i);
      asked.push(model);
      return answers[Math.min(asked.length, answers.length) - 1]();
    };
    return asked;
  };
  const says = (text, finishReason = 'STOP') => () => Response.json({ candidates: [{ finishReason, content: { parts: [{ text }] } }] });
  const status = (n) => () => Response.json({ error: { message: 'sorry' } }, { status: n });
  const silent = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };

  for (const first of [status(503), status(429), silent, says('')]) {
    const asked = google([first, says('{"shots":[1]}')]);
    assert.equal((await read('screenplay')).content, '{"shots":[1]}');
    assert.deepEqual(asked, ['gemini-3.8-flash', 'gemini-3.6-flash']);
  }
  let asked = google([says('{}')]);
  await read('shot');
  assert.deepEqual(asked, ['gemini-3.5-flash-lite']);
  google([silent]);
  await assert.rejects(read('screenplay'), /took too long/);
  asked = google([status(402)]);
  await assert.rejects(read('screenplay'), /on our side/);
  assert.equal(asked.length, 1); // an empty account will not answer the second time either
  assert.ok(log.mock.callCount() > 0);
  google([says('{"shots":[', 'MAX_TOKENS')]);
  await assert.rejects(read('screenplay'), code('too_long'));
});

test('whole scripts have their own, lower daily limit', async () => {
  const b = backend();
  const read = (kind) => b.call('parse', 'PRO', { kind, system_prompt: 's', text: 't' });
  for (let i = 0; i < 40; i++) await read('screenplay');
  await assert.rejects(read('screenplay'), code('daily_limit'));
  await read('shot');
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

test("trouble with our own provider accounts never reads like the customer's problem", async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const b = withMedia(5), { fetch } = b.deps;
  const refuse = (host, status, body) => { b.deps.fetch = async (u, i) => (new URL(String(u)).hostname === host ? Response.json(body, { status }) : fetch(u, i)); };
  const calm = (e) => e.code === 'provider' && /on our side/.test(e.message) && !/upgrade|top up|cartesia|fal\.ai|40\d/i.test(e.message);
  refuse('api.cartesia.ai', 402, { message: 'This feature is not available on the free tier, please upgrade your subscription at (https://play.cartesia.ai/subscription)' });
  await assert.rejects(b.call('clone_voice', 'STUDIO', { name: 'Ana', audio_url: LINE }), calm);
  await assert.rejects(b.call('speak', 'STUDIO', { voice_id: 'voice-123', text: 'hello' }), calm);
  refuse('queue.fal.run', 403, { detail: 'User is locked. Reason: Exhausted balance. Top up your balance at fal.ai/dashboard/billing.' });
  await assert.rejects(b.call('submit', 'STUDIO', { feature: 'panel', params: PARAMS.panel }), calm);
  assert.equal(credits(b, 'STUDIO'), STUDIO);
  assert.match(logged.mock.calls.map((c) => c.arguments.join(' ')).join('\n'), /free tier[^]*Exhausted balance/);
  refuse('queue.fal.run', 422, { detail: [{ msg: 'The picture is too small' }] });
  await assert.rejects(b.call('submit', 'STUDIO', { feature: 'panel', params: PARAMS.panel }), /picture is too small/);
});

test('a picture refused for its content says so in plain words and costs nothing', async () => {
  const b = backend({ polls: 0 }), { fetch } = b.deps;
  const { generation_id } = await b.call('submit', 'PRO', { feature: 'panel', params: PARAMS.panel });
  const detail = [{ loc: ['body', 'prompt'], msg: 'The content could not be processed because it was flagged by a content checker.', type: 'content_policy_violation' }];
  b.deps.fetch = async (u, i) => (/requests\/[^/]+$/.test(new URL(String(u)).pathname) ? Response.json({ detail }, { status: 422 }) : fetch(u, i));
  const s = await b.call('status', 'PRO', { generation_id });
  assert.deepEqual([s.status, s.refunded], ['failed', true]);
  assert.ok(refusedForContent(s.error)); // the app then links to the rules
  assert.equal(credits(b), PRO);
});

test('a job that ends with a server error at the provider fails at once, and a short hiccup does not', async () => {
  const b = backend({ polls: 0 }), { fetch } = b.deps;
  const { generation_id } = await b.call('submit', 'PRO', { feature: 'pose', params: PARAMS.pose });
  const answer = (body) => { b.deps.fetch = async (u, i) => (/requests\/[^/]+$/.test(new URL(String(u)).pathname) ? new Response(body, { status: 503 }) : fetch(u, i)); };
  answer('<html>Bad gateway</html>');
  await assert.rejects(b.call('status', 'PRO', { generation_id }), code('provider_busy')); // the app keeps waiting
  answer(JSON.stringify({ detail: [{ loc: ['body'], msg: 'Downstream service unavailable', type: 'downstream_service_unavailable' }] }));
  const s = await b.call('status', 'PRO', { generation_id });
  assert.deepEqual([s.status, s.refunded], ['failed', true]);
  assert.equal(credits(b), PRO);
});
