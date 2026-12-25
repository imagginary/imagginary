/** Stand-ins for Ollama, ComfyUI and Python, and a server for the downloads, so the whole local setup runs in a second. */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createLocalSetup } from '../../public/localSetup.mjs';

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

/** A tiny but valid .safetensors file. */
export function tinyModel(bytes = 200_000) {
  const head = Buffer.from(JSON.stringify({ a: { dtype: 'U8', shape: [bytes], data_offsets: [0, bytes] } }));
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(head.length));
  return Buffer.concat([size, head, Buffer.alloc(bytes, 7)]);
}

const program = (file, code) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `#!${process.execPath}\n${code}`, { mode: 0o755 }); };

// `ollama serve`: keeps its models in a file, and downloads one in a few steps.
const OLLAMA = `
const http = require('http'), fs = require('fs'), path = require('path');
const [host, port] = process.env.OLLAMA_HOST.split(':'), dir = path.join(process.env.HOME, '.ollama', 'models'), list = path.join(dir, 'list.json');
fs.mkdirSync(dir, { recursive: true });
const models = () => { try { return JSON.parse(fs.readFileSync(list)); } catch { return []; } };
http.createServer((q, r) => {
  if (q.url === '/api/tags') return r.end(JSON.stringify({ models: models().map((name) => ({ name })) }));
  if (q.url !== '/api/pull') return r.end('{}');
  let b = ''; q.on('data', (d) => b += d).on('end', async () => {
    const { model } = JSON.parse(b), mode = fs.existsSync(path.join(process.env.HOME, 'pull')) ? fs.readFileSync(path.join(process.env.HOME, 'pull'), 'utf8') : '';
    fs.appendFileSync(path.join(process.env.HOME, 'pulls'), model + '\\n');
    if (mode === 'fail' || (mode === 'fail-big' && model.endsWith('3b'))) return r.end(JSON.stringify({ error: 'no route to host' }) + '\\n');
    for (const done of [0, 9e8, 19e8]) { r.write(JSON.stringify({ status: 'pulling', total: 19e8, completed: done }) + '\\n'); await new Promise((n) => setTimeout(n, mode === 'slow' ? 60000 : 5)); }
    fs.writeFileSync(list, JSON.stringify([...models(), model])); r.end(JSON.stringify({ status: 'success' }) + '\\n');
  });
}).listen(port, host);`;

// Python: makes an environment (a copy of itself), "installs" packages, and runs ComfyUI's main.py.
const PYTHON = `
const fs = require('fs'), path = require('path'), http = require('http'), a = process.argv.slice(2);
if (a[0] === '--version') { console.log('Python 3.12'); process.exit(0); }
if (a[0] === '-c') { console.log(a[1].includes('version_info') ? (fs.existsSync(path.join(process.env.HOME, 'python-old')) ? 'cp39' : 'cp312') : 'True'); process.exit(0); }
if (a[0] === '-m' && a[1] === 'venv') { const f = path.join(a[2], 'bin', 'python3'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.copyFileSync(__filename, f); fs.chmodSync(f, 0o755); process.exit(0); }
if (a[0] === '-m' && a[1] === 'pip') {
  fs.appendFileSync(path.join(process.env.HOME, 'pip-calls'), a.slice(3).join(' ') + '\\n');
  if (fs.existsSync(path.join(process.env.HOME, 'pip-fails'))) { console.error('no network'); process.exit(1); }
  if (fs.existsSync(path.join(process.env.HOME, 'pip-old')) && a.includes('--uploaded-prior-to')) { console.error('no such option: --uploaded-prior-to'); process.exit(2); }
  if (a.includes('--upgrade')) process.exit(0);
  // The part for the graphics card: installed from files that have to be there
  if (a.includes('--no-index')) { for (const f of a.filter((x) => x.endsWith('.whl'))) if (fs.readFileSync(f, 'utf8') !== 'wheel ' + path.basename(f)) { console.error('BadZipFile'); process.exit(1); } process.exit(0); }
  console.log('Collecting torch\\nInstalling collected packages: torch'); fs.writeFileSync('installed', ''); process.exit(0);
}
if (a[0] === 'main.py') {
  if (!fs.existsSync('installed') || fs.existsSync(path.join(process.env.HOME, 'engine-broken'))) { console.error('ModuleNotFoundError: torch'); process.exit(1); }
  const dir = path.join('models', 'checkpoints');
  http.createServer((q, r) => r.end(JSON.stringify(q.url.startsWith('/object_info') ? { CheckpointLoaderSimple: { input: { required: { ckpt_name: [fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.safetensors')) : []] } } } } : {}))).listen(a[a.indexOf('--port') + 1], '127.0.0.1');
}`;

export async function localParts(t, { reader = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'imagginary-setup-'));
  const resourcesPath = path.join(home, 'Resources');
  const python = path.join(home, 'tools', 'python3');
  if (reader) program(path.join(resourcesPath, 'bin', 'ollama'), OLLAMA);
  program(python, PYTHON);

  // The ComfyUI archive, packed like the ones on GitHub
  const source = path.join(home, 'src', 'ComfyUI-0.3.12');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'main.py'), '');
  fs.writeFileSync(path.join(source, 'requirements.txt'), 'torch\n');
  execFileSync('tar', ['-czf', path.join(home, 'engine.tar.gz'), '-C', path.join(home, 'src'), 'ComfyUI-0.3.12']);

  const wheels = ['torch-2.11.0', 'torchvision-0.26.0', 'torchaudio-2.11.0'].map((p) => `${p}+cu128-cp312-cp312-${process.platform === 'win32' ? 'win_amd64' : 'manylinux_2_28_x86_64'}.whl`);
  const files = { ...Object.fromEntries(wheels.map((w) => [`/card/cu128/${encodeURIComponent(w)}`, Buffer.from(`wheel ${w}`)])), '/engine': fs.readFileSync(path.join(home, 'engine.tar.gz')), '/model': tinyModel() };
  const requests = [];
  const web = { files, requests, cutAt: 0, cutAlways: false, status: 0 };
  const server = http.createServer((q, r) => {
    requests.push([q.url, q.headers.range ?? '']);
    if (web.status) { r.statusCode = web.status; return r.end('<html>no</html>'); }
    if (!q.url.startsWith('/files')) { r.writeHead(302, { location: `/files${q.url}` }); return r.end(); }
    const body = files[q.url.slice(6)], from = Number(q.headers.range?.match(/\d+/)?.[0] ?? 0);
    if (from >= body.length && from) { r.statusCode = 416; return r.end(); }
    r.writeHead(from ? 206 : 200, { 'content-length': body.length - from });
    if (web.cutAt && q.url === '/files/model') { const n = web.cutAt; if (!web.cutAlways) web.cutAt = 0; r.write(body.subarray(from, from + n)); return setTimeout(() => r.destroy(), 20); }
    r.end(body.subarray(from));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  const ports = { reader: await freePort(), engine: await freePort() };
  const states = [], log = [], open = [];
  const make = (more = {}) => {
    const setup = createLocalSetup({
      home, temp: path.join(home, 'src'), resourcesPath, ports, ollama: path.join(home, 'no-ollama'), pythons: [python], engineUrl: `${url}/engine`, modelUrl: `${url}/model`, cardUrl: `${url}/card`, graphicsCard: async () => null,
      freeBytes: async () => 100 * 1024 ** 3, times: { poll: 20, readerStart: 5000, engineStart: 5000, stall: 3000, retry: 1, update: 0 },
      onChange: (s) => states.push(s), log: (l) => log.push(l), ...more,
    });
    open.push(setup);
    return setup;
  };
  t.after(async () => { for (const s of open) s.quit(); server.close(); server.closeAllConnections(); await new Promise((r) => setTimeout(r, 50)); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); });
  const comfy = path.join(home, 'ComfyUI');
  return { home, comfy, model: path.join(comfy, 'models', 'checkpoints', 'dreamshaper_8.safetensors'), web, states, log, ports, make, has: (p) => fs.existsSync(path.join(home, p)), put: (p, text = '') => { fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true }); fs.writeFileSync(path.join(home, p), text); }, remove: (p) => fs.rmSync(path.join(home, p), { recursive: true, force: true }) };
}
