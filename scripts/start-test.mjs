/**
 * Starts the packaged app and checks that its window really opens, with the bundled tools in place.
 *
 *   npm run dist -- --dir && node scripts/start-test.mjs
 *   node scripts/start-test.mjs path/to/the/program
 *
 * CI runs this on Windows, macOS and Linux before a release. Needs Node 22 or newer.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 9377;
const PROGRAMS = {
  win32: ['release/win-unpacked/Imagginary.exe'],
  darwin: ['release/mac-arm64/Imagginary.app/Contents/MacOS/Imagginary'],
  linux: ['release/linux-unpacked/imagginary', 'release/linux-unpacked/Imagginary'],
};
const TOOLS = { win32: ['ffmpeg-win.exe', 'ffprobe-win.exe'], darwin: ['ffmpeg-mac', 'ffprobe-mac'], linux: ['ffmpeg-linux', 'ffprobe-linux'] };

const program = process.argv[2] ?? PROGRAMS[process.platform].find((p) => fs.existsSync(p));
if (!program || !fs.existsSync(program)) fail('The packaged app was not found. Build it first.');
const resources = process.platform === 'darwin' ? path.join(path.dirname(program), '../Resources') : path.join(path.dirname(program), 'resources');

let failed = false;
const check = (name, ok, details = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${ok || !details ? '' : `: ${details}`}`); if (!ok) failed = true; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fail(message) { console.error(`✗ ${message}`); process.exit(1); }

// 1. What is packed with the app
for (const tool of TOOLS[process.platform]) {
  let ok = false, details = '';
  try { ok = /version/.test(execFileSync(path.join(resources, 'bin', tool), ['-version'], { encoding: 'utf8' })); } catch (e) { details = e.message.split('\n')[0]; }
  check(`${tool} runs`, ok, details);
}
let encoders = '';
try { encoders = execFileSync(path.join(resources, 'bin', TOOLS[process.platform][0]), ['-hide_banner', '-encoders'], { encoding: 'utf8' }); } catch { /* reported above */ }
const missing = ['libx264', 'aac', 'pcm_s16le'].filter((e) => !new RegExp(` ${e} `).test(encoders));
check('ffmpeg can write the video and sound formats of the exports', missing.length === 0, `missing: ${missing.join(', ')}`);
const config = JSON.parse(fs.readFileSync(path.join(resources, 'config.json'), 'utf8'));
const secrets = Object.keys(config).filter((k) => /API_KEY|ANON_KEY|SERVICE_ROLE|SECRET_KEY|WEBHOOK_SECRET|PASSWORD|TOKEN/.test(k));
check('no provider or payment key is packed', secrets.length === 0, secrets.join(', '));

// 2. The app itself
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'imagginary-start-'));
const log = [];
const app = spawn(program, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  env: { ...process.env, IMAGGINARY_START_TEST: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
});
for (const stream of [app.stdout, app.stderr]) stream.on('data', (d) => log.push(String(d)));
let ended = null;
app.on('exit', (code, signal) => { ended = signal ?? code; });

let page;
for (let i = 0; i < 60 && !page && ended === null; i++) {
  await sleep(1000);
  const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()).catch(() => []);
  page = list.find((t) => t.type === 'page' && /dist\/index\.html/.test(t.url));
}
check('the main window opens', !!page, ended === null ? 'not within a minute' : `the app ended with ${ended}`);

if (page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no connection to the window')); });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); };
  const send = (method, params = {}) => new Promise((resolve) => { waiting.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const read = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;

  let text = '';
  for (let i = 0; i < 20 && text.length < 50; i++) { await sleep(500); text = (await read('document.getElementById("root")?.innerText ?? ""')) ?? ''; }
  check('the window shows the app', text.length >= 50, `only ${text.length} characters of text`);
  check('the window can talk to the main process', (await read('typeof window.electronAPI?.cloudPanel')) === 'function');
  await sleep(3000);
  check('the app keeps running', ended === null, `ended with ${ended}`);
  void send('Browser.close');
}

for (let i = 0; i < 10 && ended === null; i++) await sleep(500);
if (ended === null) app.kill('SIGKILL');
if (failed) console.log(`--- last lines of the app's log ---\n${log.join('').split('\n').slice(-40).join('\n')}`);
await sleep(500);
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
process.exit(failed ? 1 : 0);
