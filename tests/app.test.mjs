import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mediaSeconds } from '../supabase/functions/_shared/media.ts';
import { createCloudClient } from '../public/cloudClient.mjs';
import { registerCloudHandlers } from '../public/cloudHandlers.mjs';
import { parseSayVoices, pickSayVoice, versionAtLeast } from '../public/voice.mjs';
import { backend, serve } from './helpers/backend.mjs';
import { mp4Header, wav } from './helpers/media.mjs';
import { PLANS } from '../supabase/functions/_shared/pricing.ts';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const names = (text, re) => [...new Set([...text.matchAll(re)].map((m) => m[1]))].sort();

test('the window, the bridge and the main process offer the same functions', () => {
  const preload = read('public/preload.js');
  const main = ['electron', 'cloudHandlers', 'unsavedWork', 'updates', 'voice'].map((f) => read(`public/${f}.mjs`)).join('\n');
  const typed = names(read('src/types/electron.ts').split('interface ElectronAPI')[1], /^ {2}(\w+): /gm);
  assert.ok(typed.length > 60);
  assert.deepEqual(names(preload, /^ {2}(\w+): /gm), typed);
  const handled = names(main, /(?:handle|on)\('([\w-]+)'/g);
  for (const channel of names(preload, /ipcRenderer\.(?:invoke|send|sendSync)\('([\w-]+)'/g)) assert.ok(handled.includes(channel), `nothing handles ${channel}`);
});

test('no provider or payment key can end up in the app', () => {
  const secret = /(FAL|GEMINI|DEEPSEEK|CARTESIA|ELEVENLABS|SYNCSO|DODO)_API_KEY/;
  for (const f of ['scripts/write-config.js', '.github/workflows/build.yml', 'webpack.config.js', 'public/electron.mjs', 'public/cloudHandlers.mjs', 'public/cloudClient.mjs']) assert.doesNotMatch(read(f), secret, f);
});

test('both security policies are the same', () => {
  const header = [...read('public/electron.mjs').split("'Content-Security-Policy': [")[1].split('],')[0].matchAll(/"([^"]+)"/g)].map((m) => m[1]).join('');
  assert.equal(read('public/index.html').match(/content="(default-src[^"]+)"/)[1], header);
});

test('media length is read from WAV, MP4 and MOV headers', () => {
  assert.equal(mediaSeconds(wav(2.5)), 2.5);
  assert.equal(mediaSeconds(mp4Header(4.5)), 4.5);
  assert.equal(mediaSeconds(mp4Header(7, { long: true, scale: 24000 })), 7);
  assert.equal(mediaSeconds(Buffer.from('hello')), null);
});

test('built-in voices match language first, then gender', () => {
  const voices = parseSayVoices('Samantha            en_US    # Hello\nDaniel              en_GB    # Hello\nAlex                en_US    # Hi\nLekha               hi_IN    # नमस्ते\nBad News            en_US    # x\n');
  assert.equal(voices.length, 5);
  assert.equal(pickSayVoice(voices, 'en-US', 'male').name, 'Alex');
  assert.equal(pickSayVoice(voices, 'en-US', 'female').name, 'Samantha');
  assert.equal(pickSayVoice(voices, 'en-GB', 'male').name, 'Daniel');
  assert.equal(pickSayVoice(voices, 'hi-IN', 'male').name, 'Lekha');
  assert.equal(pickSayVoice(voices, 'ja-JP', 'male'), null);
  assert.equal(versionAtLeast('edge-tts 7.2.8', '7.4.2'), false);
  assert.equal(versionAtLeast('edge-tts 7.10.0', '7.4.2'), true);
});

test('a finished panel is uploaded once, however many later panels follow it', async () => {
  const handlers = {}, sent = [], runs = [];
  registerCloudHandlers({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on: () => {} },
    config: () => '',
    cloud: { upload: async (bytes) => { sent.push(bytes.toString()); return `url-${sent.length}`; }, run: async (feature, params) => { runs.push([feature, params]); return Buffer.from('PNG'); } },
  });
  const picture = (text) => `data:image/png;base64,${Buffer.from(text).toString('base64')}`;
  const draw = (earlier, references) => handlers['cloud-character-panel']({ sender: { send() {} } }, { prompt: 'x', width: 1, height: 1, references, earlier });
  assert.equal((await draw([{ image: picture('one'), samePlace: true }], [])).success, true);
  await draw([{ image: picture('one'), samePlace: true }, { image: picture('two'), samePlace: false }], [picture('Kane')]);
  assert.deepEqual(sent.toSorted(), ['Kane', 'one', 'two']);
  assert.deepEqual(runs[1][1].earlier_panels.map((e) => e.same_place), [true, false]);
  assert.equal(runs[1][1].earlier_panels[0].url, runs[0][1].earlier_panels[0].url);
});

test('nothing is sent to the cloud before the user has confirmed that they are an adult', async (t) => {
  const b = backend({ polls: 1, media: { 'image.png': Buffer.from('PNG') } });
  const server = await serve(b);
  t.after(server.close);
  let adult = false, asked = 0;
  const fetchFn = (url, init) => { asked++; return String(url).startsWith(server.url) ? fetch(url, init) : b.provider.fetch(url, init); };
  const client = createCloudClient({ url: server.url, anonKey: 'anon', getLicenseKey: () => 'PRO', isAdult: () => adult, fetchFn, sleep: async () => {} });
  const tooYoung = (e) => e.code === 'age';
  await assert.rejects(client.run('panel', { prompt: 'a cat' }), tooYoung);
  await assert.rejects(client.upload(Buffer.from('abc'), 'image/png', 'x.png'), tooYoung);
  for (const action of ['parse', 'describe_motion', 'clone_voice', 'speak', 'submit']) await assert.rejects(client.call(action), tooYoung);
  assert.equal(asked, 0);
  await client.call('balance'); // the license itself can be used and checked
  adult = true;
  assert.equal((await client.run('panel', { prompt: 'a cat' })).toString(), 'PNG');
});

test('a weak connection does not cost a finished picture', async (t) => {
  const b = backend({ polls: 1, media: { 'image.png': Buffer.from('PNG') } });
  const server = await serve(b);
  t.after(server.close);
  const troubles = [], uploads = []; // what happens to the next downloads and uploads
  const fetchFn = (url, init) => {
    if (String(url).startsWith(server.url)) return fetch(url, init);
    if (init?.method === 'PUT' && uploads.shift() === 'broken') return Promise.reject(new TypeError('fetch failed'));
    const trouble = String(url).includes('/result/') && troubles.shift();
    if (trouble === 'broken') return Promise.reject(new TypeError('fetch failed'));
    if (trouble === 'silent') return new Promise(() => {});
    if (trouble === 'stops') return Promise.resolve(new Response(new ReadableStream({ start: (c) => c.enqueue(Buffer.from('P')) })));
    return b.provider.fetch(url, init);
  };
  const client = createCloudClient({ url: server.url, anonKey: 'anon', getLicenseKey: () => 'PRO', fetchFn, sleep: async () => {}, quietMs: 30 });
  const paid = () => PLANS.pro.monthlyCredits - b.db.accounts.get('PRO').subscription_credits;
  const seen = [];
  const draw = () => client.run('best_panel', { prompt: 'a cat' }, { onProgress: (_pct, msg) => seen.push(msg) });

  troubles.push('broken', 'silent', 'stops', 'broken');
  assert.equal((await draw()).toString(), 'PNG');
  assert.equal(paid(), 4);
  assert.match(seen.at(-1), /^Downloading.*trying again/);

  // The connection stays away: the same request later gets the finished picture, and only a new one is paid for.
  troubles.push(...Array(20).fill('broken'));
  await assert.rejects(draw(), (e) => e.code === 'download' && /will not cost anything more/.test(e.message));
  assert.equal(paid(), 8);
  assert.equal((await draw()).toString(), 'PNG');
  assert.equal(paid(), 8);
  await draw();
  assert.equal(paid(), 12);

  uploads.push('broken', 'broken');
  assert.equal(b.provider.files.get(new URL(await client.upload(Buffer.from('abc'), 'image/png', 'x.png')).pathname).toString(), 'abc');
  uploads.push('broken', 'broken', 'broken');
  await assert.rejects(client.upload(Buffer.from('abc'), 'image/png', 'x.png'), (e) => e.code === 'network');

  // Cancel also ends the tries
  const stop = new AbortController();
  troubles.push(...Array(20).fill('broken'));
  await assert.rejects(client.run('panel', { prompt: 'a dog' }, { signal: stop.signal, onProgress: (_pct, msg) => { if (/trying again/.test(msg)) stop.abort(); } }), (e) => e.code === 'canceled');
  assert.ok(troubles.length > 15);
});

test('the app gets its picture from the backend over HTTP, and reports problems clearly', async (t) => {
  const b = backend({ polls: 2, media: { 'image.png': Buffer.from('PNG') } });
  const server = await serve(b);
  t.after(server.close);
  let balance = null;
  let key = 'PRO';
  const fetchFn = (url, init) => (String(url).startsWith(server.url) ? fetch(url, init) : b.provider.fetch(url, init));
  const client = createCloudClient({ url: server.url, anonKey: 'anon', getLicenseKey: () => key, onBalance: (x) => { balance = x; }, fetchFn, sleep: async () => {} });

  const seen = [];
  const picture = await client.run('panel', { prompt: 'a cat' }, { onProgress: (_pct, msg) => seen.push(msg) });
  assert.equal(picture.toString(), 'PNG');
  assert.equal(balance.subscription_credits, PLANS.pro.monthlyCredits - 1);
  assert.deepEqual([...new Set(seen)], ['Generating…', 'Downloading…']);

  const url = await client.upload(Buffer.from('abc'), 'image/png', 'x.png');
  assert.equal(b.provider.files.get(new URL(url).pathname).toString(), 'abc');

  b.provider.stuck = true;
  const stop = new AbortController();
  await assert.rejects(client.run('motion', { prompt: 'x', image_url: url }, { signal: stop.signal, onProgress: () => stop.abort() }), (e) => e.code === 'canceled');
  assert.equal(b.db.accounts.get('PRO').subscription_credits, PLANS.pro.monthlyCredits - 1);

  // Cancel works at once, not at the next check
  const slow = createCloudClient({ url: server.url, anonKey: 'anon', getLicenseKey: () => key, fetchFn, sleep: () => new Promise(() => {}) });
  const now = new AbortController();
  await assert.rejects(slow.run('motion', { prompt: 'x', image_url: url }, { signal: now.signal, onProgress: () => setTimeout(() => now.abort(), 10) }), (e) => e.code === 'canceled');
  assert.equal(b.db.accounts.get('PRO').subscription_credits, PLANS.pro.monthlyCredits - 1);

  key = 'NOPE';
  await assert.rejects(client.call('balance'), (e) => e.code === 'license_inactive');
  key = '';
  await assert.rejects(client.call('balance'), (e) => e.code === 'no_license');
});
