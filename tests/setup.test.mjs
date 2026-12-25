/** Drawing on the user's own computer: what is fetched, when, and what happens when it goes wrong. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { cardBuild, fetchMissing, isCompleteModel, streamDownload } from '../public/localSetup.mjs';
import { localParts, tinyModel } from './helpers/localparts.mjs';

const only = { skip: process.platform === 'win32' ? 'the stand-in programs need a Mac or Linux' : false };
const messages = fs.readFileSync(new URL('../src/services/localDrawing.ts', import.meta.url), 'utf8');
const { fasterDrawing, localDrawing } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(messages))}`);
const main = fs.readFileSync(new URL('../public/electron.mjs', import.meta.url), 'utf8');

test('the window opens before anything else is started', () => {
  const start = main.slice(main.indexOf('app.whenReady()'));
  assert.ok(start.indexOf('createMainWindow();') > 0);
  assert.ok(start.indexOf('createMainWindow();') < start.indexOf('startLocalParts();'));
  assert.doesNotMatch(start.slice(0, start.indexOf('createMainWindow();')), /await (?!startComfyUIProxy)/, 'the window waits for something');
  assert.doesNotMatch(main, /Applications\/Ollama\.app/, 'the app writes into another app');
});

test('only people who draw on this computer get the big downloads', () => {
  for (const [licensed, choice, done, downloads] of [
    [false, undefined, false, true],  // free: the setup starts with the first start
    [false, false, false, false],     // … unless they pressed Stop
    [true, undefined, false, false],  // Pro and Studio: nothing unasked
    [true, true, false, true],        // … but it goes on after a restart if they asked
    [false, undefined, true, false],  // it was complete once: only start it
    [true, true, true, false],
  ]) assert.equal(fetchMissing({ licensed, choice, done }), downloads, JSON.stringify({ licensed, choice, done }));
});

test('starting without downloads fetches nothing at all', only, async (t) => {
  const p = await localParts(t);
  const s = await p.make().start();
  assert.equal(s.phase, 'needed');
  assert.deepEqual(p.web.requests, []);
  assert.ok(!p.has('pulls') && !p.has('ComfyUI') && !p.has('.ollama'));
});

test('a first setup installs and starts all three parts, and says what it does', only, async (t) => {
  const p = await localParts(t);
  const s = await p.make().start({ download: true });
  assert.equal(s.phase, 'ready', p.log.join('\n'));
  assert.ok(isCompleteModel(p.model));
  assert.ok(!p.has('ComfyUI/.imagginary-unfinished'));
  const said = p.states.map((x) => `${x.step} ${x.message}`).join('\n');
  for (const part of [/1 Downloading the script reader: 858 of 1,812 MB/, /2 Downloading the drawing engine/, /2 Installing the drawing engine: torch/, /3 Downloading the drawing model/]) assert.match(said, part);
  assert.doesNotMatch(said, /Ollama|ComfyUI|pip|venv/, 'plain words only');

  // The next start fetches nothing
  const before = p.web.requests.length;
  const again = p.make();
  assert.equal((await again.start()).phase, 'ready');
  assert.equal(p.web.requests.length, before);
});

test('stopping keeps what is there, and the next try goes on from it', only, async (t) => {
  const p = await localParts(t);
  p.put('pull', 'slow');
  const setup = p.make();
  const run = setup.start({ download: true });
  while (!p.states.some((x) => /858 of/.test(x.message) || /0 of/.test(x.message))) await new Promise((r) => setTimeout(r, 10));
  await setup.stop();
  assert.equal((await run).phase, 'needed');
  p.remove('pull');
  assert.equal((await setup.start({ download: true })).phase, 'ready');
});

test('asking for the setup while the app is still starting its parts is not lost', only, async (t) => {
  const p = await localParts(t);
  const setup = p.make();
  void setup.start();
  assert.equal((await setup.start({ download: true })).phase, 'ready');
});

test('a broken connection continues where it stopped', only, async (t) => {
  const p = await localParts(t);
  p.web.cutAt = 50_000;
  assert.equal((await p.make().start({ download: true })).phase, 'ready');
  assert.ok(isCompleteModel(p.model));
  const ranges = p.web.requests.filter(([u, r]) => u === '/files/model' && r).map(([, r]) => r);
  assert.deepEqual(ranges, ['bytes=50000-']);
});

test('a connection that breaks again and again is enough, as long as something arrives', only, async (t) => {
  const p = await localParts(t);
  Object.assign(p.web, { cutAt: 15_000, cutAlways: true }); // the model has 200,000 bytes
  assert.equal((await p.make().start({ download: true })).phase, 'ready', p.log.slice(-5).join('\n'));
  assert.ok(isCompleteModel(p.model));
  assert.ok(p.web.requests.filter(([u]) => u === '/files/model').length > 12);
});

test('everybody gets the tested packages of the engine, not the newest ones', only, async (t) => {
  const calls = (p) => fs.readFileSync(path.join(p.home, 'pip-calls'), 'utf8').trim().split('\n');
  const p = await localParts(t);
  await p.make().start({ download: true });
  assert.match(calls(p).at(-1), /--uploaded-prior-to 20\d\d-\d\d-\d\dT00:00:00Z -r requirements.txt requests$/);
  // An old Python has a pip that cannot do that
  const old = await localParts(t);
  old.put('pip-old');
  assert.equal((await old.make().start({ download: true })).phase, 'ready');
  assert.doesNotMatch(calls(old).at(-1), /uploaded/);
});

const wheels = (p) => p.web.requests.filter(([u]) => u.startsWith('/files/card')).map(([u]) => decodeURIComponent(u).split('/').at(-1));
const pipCalls = (p) => fs.readFileSync(path.join(p.home, 'pip-calls'), 'utf8').trim().split('\n');
const left = (p) => fs.readdirSync(p.comfy).filter((f) => f.includes('.whl'));

test('the files that fit the graphics card', () => {
  for (const [smi, build] of [
    ['12.0, 591.44', 'cu128'], // RTX 5070
    ['8.6, 551.23', 'cu128'],  // RTX 3060
    ['7.5, 528.02', 'cu128'],  // GTX 1660
    ['6.1, 560.94', 'cu126'],  // GTX 1080
    ['5.0, 560.94\r\n8.9, 560.94\r\n', 'cu128'], // two cards
    ['8.6, 472.12', null],     // the driver is too old
    ['3.5, 474.89', null], ['[N/A], 591.44', null], ['No devices were found', null], ['', null],
  ]) assert.equal(cardBuild(smi), build, smi);
});

test('a computer with an NVIDIA card gets the engine that uses it', only, async (t) => {
  const p = await localParts(t);
  const s = await p.make({ graphicsCard: async () => 'cu128' }).start({ download: true });
  assert.equal(s.phase, 'ready', p.log.join('\n'));
  assert.ok(s.card);
  assert.equal(wheels(p).length, 3);
  const calls = pipCalls(p), own = calls.findIndex((c) => /--no-index --no-deps (\.\/torch\S+\+cu128-cp312\S+\.whl ?){3}$/.test(c));
  assert.ok(own > 0 && own < calls.findIndex((c) => /requirements/.test(c)), calls.join('\n')); // before the rest
  assert.deepEqual(left(p), []);
  assert.match(p.states.map((x) => x.message).join('\n'), /Downloading the part for your graphics card: [\d,]+ of/);

  const none = await localParts(t); // without a card nothing of it is fetched
  assert.ok(!(await none.make().start({ download: true })).card);
  assert.deepEqual(wheels(none), []);
  const old = await localParts(t); // no files for this Python: the usual parts have to do
  old.put('python-old');
  assert.equal((await old.make({ graphicsCard: async () => 'cu128' }).start({ download: true })).phase, 'ready');
  assert.deepEqual(wheels(old), []);
});

test('an engine without the part for the card goes on drawing while it is fetched, and uses it from the next start', only, async (t) => {
  const p = await localParts(t), card = { graphicsCard: async () => 'cu128' };
  const first = p.make();
  await first.start({ download: true });
  const torch = 'ComfyUI/venv/lib/python3.12/site-packages/torch/version.py';
  p.put(torch, "__version__ = '2.16.0+cpu'\ncuda: Optional[str] = None\n");
  const before = pipCalls(p).length;
  const setup = p.make(card);
  assert.equal((await setup.start()).phase, 'ready');
  await setup.getFaster();
  assert.deepEqual([setup.state().phase, setup.state().faster, left(p).length], ['ready', 'ready', 3]);
  assert.equal(pipCalls(p).length, before, 'nothing changes under a running engine');
  setup.quit(); first.quit();
  await new Promise((r) => setTimeout(r, 200));

  fs.appendFileSync(path.join(p.comfy, left(p)[0]), 'x'); // a damaged file does no harm …
  const next = p.make(card);
  assert.equal((await next.start()).phase, 'ready', p.log.slice(-5).join('\n'));
  assert.deepEqual(left(p), []);
  await next.getFaster(); // … and is fetched again
  next.quit();
  await new Promise((r) => setTimeout(r, 200));
  const last = p.make(card);
  assert.equal((await last.start()).phase, 'ready');
  assert.match(pipCalls(p).at(-1), /--no-index/);
  assert.deepEqual(left(p), []);

  // With the part in place there is nothing to do, and without a card neither
  p.put(torch, "__version__ = '2.11.0+cu128'\ncuda: Optional[str] = '12.8'\n");
  const requests = p.web.requests.length;
  await last.getFaster();
  assert.deepEqual([last.state().faster, p.web.requests.length], [null, requests]);
});

test('one part in trouble does not hold up the others, and Try again finishes the job', only, async (t) => {
  const p = await localParts(t);
  p.put('pull', 'fail');
  const setup = p.make();
  const s = await setup.start({ download: true });
  assert.equal(s.phase, 'failed');
  assert.match(s.error, /script reader could not be downloaded/);
  assert.ok(isCompleteModel(p.model), 'the drawing model is there already');
  p.remove('pull');
  assert.equal((await setup.start({ download: true })).phase, 'ready');
});

test('the smaller reader is used when the big one cannot be downloaded', only, async (t) => {
  const p = await localParts(t);
  p.put('pull', 'fail-big');
  assert.equal((await p.make().start({ download: true })).phase, 'ready');
  assert.deepEqual(fs.readFileSync(path.join(p.home, 'pulls'), 'utf8').trim().split('\n'), [...Array(6).fill('qwen2.5:3b'), 'qwen2.5:1.5b']);
});

test('an installation that broke off halfway is finished, not mistaken for a working one', only, async (t) => {
  const p = await localParts(t);
  p.put('pip-fails');
  const setup = p.make();
  const s = await setup.start({ download: true });
  assert.equal(s.phase, 'failed');
  assert.match(s.error, /drawing engine could not be installed/);
  assert.equal((await p.make().start()).phase, 'needed');
  p.remove('pip-fails');
  assert.equal((await setup.start({ download: true })).phase, 'ready');
});

test('an engine that does not start is reported at once and repaired by Try again', only, async (t) => {
  const p = await localParts(t);
  const setup = p.make();
  p.put('ComfyUI/main.py'); // left by an older version, without its packages
  p.put('ComfyUI/requirements.txt', 'torch\n');
  const s = await setup.start();
  assert.equal(s.phase, 'failed');
  assert.match(s.error, /did not start. Press Try again to repair it/);
  assert.equal((await setup.start({ download: true })).phase, 'ready');
});

test('a free user with a broken engine gets it repaired without pressing anything', only, async (t) => {
  const p = await localParts(t);
  p.put('ComfyUI/main.py');
  p.put('ComfyUI/requirements.txt', 'torch\n');
  assert.equal((await p.make().start({ download: true })).phase, 'ready');
  // One that cannot be repaired is installed anew once, not for ever
  const bad = await localParts(t);
  bad.put('engine-broken');
  const s = await bad.make().start({ download: true });
  assert.equal(s.phase, 'failed');
  assert.match(s.error, /did not start. Press Try again/);
  assert.equal(bad.log.filter((l) => /did not start/.test(l)).length, 1);
});

test('a folder with somebody\'s own files is moved aside, never deleted, and its models stay in use', only, async (t) => {
  const p = await localParts(t);
  p.put('ComfyUI/notes.txt', 'precious');
  p.put('ComfyUI/models/checkpoints/realvisxl_v4.safetensors', tinyModel(500)); // 6.5 GB in real life
  assert.equal((await p.make().start({ download: true })).phase, 'ready');
  const old = fs.readdirSync(p.home).find((f) => f.startsWith('ComfyUI-old-'));
  assert.equal(fs.readFileSync(path.join(p.home, old, 'notes.txt'), 'utf8'), 'precious');
  assert.ok(isCompleteModel(path.join(p.comfy, 'models/checkpoints/realvisxl_v4.safetensors')), 'models stay in use');
});

test('a full disk and a missing Ollama are explained in plain words', only, async (t) => {
  const plain = (p) => assert.ok(p.states.every((x) => !/ENOENT|undefined|\[object/.test(`${x.error} ${x.message}`)), JSON.stringify(p.states.at(-1)));
  const full = await localParts(t);
  const noSpace = await full.make({ freeBytes: async () => 2.5 * 1024 ** 3 }).start({ download: true });
  assert.equal(noSpace.phase, 'failed');
  assert.match(noSpace.error, /free space/);
  assert.ok(!fs.existsSync(full.model));
  plain(full);
  const bare = await localParts(t, { reader: false });
  const noReader = await bare.make().start({ download: true });
  assert.equal(noReader.phase, 'failed');
  assert.match(noReader.error, /needs Ollama/);
  plain(bare);
});

test('an error page is never kept as a model', only, async (t) => {
  const p = await localParts(t);
  p.web.files['/model'] = Buffer.from('<html>please log in</html>');
  const s = await p.make().start({ download: true });
  assert.equal(s.phase, 'failed');
  assert.match(s.error, /drawing model could not be downloaded/);
  assert.deepEqual(fs.readdirSync(path.dirname(p.model)), []);
});

test('downloads end with an error instead of hanging', only, async (t) => {
  const p = await localParts(t);
  const { default: http } = await import('node:http');
  const silent = http.createServer((q, r) => { r.writeHead(200, { 'content-length': 100 }); r.write('abc'); }).listen(0, '127.0.0.1');
  await new Promise((r) => silent.once('listening', r));
  t.after(() => { silent.close(); silent.closeAllConnections(); });
  await assert.rejects(streamDownload(`http://127.0.0.1:${silent.address().port}/`, path.join(p.home, 'x'), undefined, { stallMs: 200 }));
  assert.ok(!p.has('x'));
});

test('a model file is complete only if its size fits its header', async (t) => {
  const file = path.join(fs.mkdtempSync('/tmp/imagginary-model-'), 'm.safetensors');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const good = tinyModel(1000);
  for (const [bytes, complete] of [[good, true], [good.subarray(0, 900), false], [Buffer.from('<html>'), false], [Buffer.from('<!DOCTYPE html><html></html>'), false], [Buffer.alloc(0), false]]) {
    fs.writeFileSync(file, bytes);
    assert.equal(isCompleteModel(file), complete);
  }
});

// ── What the user reads ──────────────────────────────────────────────────────

const up = { ollama: 'connected', comfyui: 'connected' }, down = { ollama: 'disconnected', comfyui: 'disconnected' };
const phase = (p, more = {}) => ({ phase: p, step: 1, message: '', percent: null, error: null, download: false, ...more });

test('drawing counts as ready only when all three parts are there', () => {
  assert.ok(localDrawing(phase('ready'), up, false, false).ready);
  assert.ok(localDrawing(phase('off'), up, false, false).ready, 'started by hand');
  for (const [services, missing] of [[down, null], [{ ...up, ollama: 'disconnected' }, false], [up, true], [up, null]]) {
    assert.ok(!localDrawing(phase('working', { download: true }), services, missing, false).ready);
  }
});

test('every state is explained in plain words, with the button that helps', () => {
  const download = phase('working', { download: true });
  const free = localDrawing(download, down, null, false), pro = localDrawing(download, down, null, true);
  assert.match(free.text, /You can already write, import and arrange/);
  assert.match(pro.text, /drawn in the cloud/);
  assert.ok(free.busy && free.canStop && !free.action);
  assert.ok(!localDrawing(phase('working'), down, null, false).canStop, 'nothing is downloaded, so there is nothing to stop');
  assert.equal(localDrawing(phase('needed'), down, null, false).action, 'Set up');
  assert.match(localDrawing(phase('needed'), down, null, true).text, /You do not need it/);
  const failed = localDrawing(phase('failed', { error: 'The disk is full.' }), down, null, false);
  assert.deepEqual([failed.text, failed.action], ['The disk is full.', 'Try again']);
  assert.equal(localDrawing(phase('ready'), down, null, false).action, 'Start again');
  assert.equal(localDrawing(phase('off'), up, true, false).action, 'Set up');
  assert.match(localDrawing(phase('working', { download: true, card: true }), down, null, false).text, /about 9 GB/);
  assert.equal(fasterDrawing(phase('ready')), null);
  assert.ok(fasterDrawing(phase('ready', { faster: 'loading' })).canStop);
  assert.match(fasterDrawing(phase('ready', { faster: 'ready' })).text, /open it again/);
  for (const p of ['working', 'needed', 'failed', 'ready']) {
    const d = localDrawing(phase(p), down, null, false);
    assert.doesNotMatch(`${d.title} ${d.text}`, /Ollama|ComfyUI|undefined|null/);
  }
});
