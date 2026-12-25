/**
 * Drawing and reading on the user's own computer, for free. Three parts are needed:
 *
 *   reader  Ollama with a small language model, turns a shot or a script into settings
 *   engine  ComfyUI, draws
 *   model   DreamShaper 8, the drawing model
 *
 * This finds, installs and starts them in the background while the window is open.
 * Missing parts are only downloaded with `download: true`; `fetchMissing` says for whom.
 * No Electron in here, so tests/setup.test.mjs can run all of it with stand-ins.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

const GB = 1024 ** 3;
const WIN = process.platform === 'win32';

export const MODEL_FILENAME = 'dreamshaper_8.safetensors';
const MODEL_URL = 'https://huggingface.co/Lykon/DreamShaper/resolve/main/DreamShaper_8_pruned.safetensors?download=true';
/** Models the app knows how to draw with. */
const KNOWN_MODELS = /dreamshaper|deliberate|realvis|absolutereality|v1-5|stable-diffusion|sd15|realism|artistic/i;

/** Language models the app can read shots with. */
const KNOWN_READERS = /^(qwen|llama|mistral|phi|gemma)/i;
/** The second one is smaller, for when the first one cannot be downloaded. */
const READER_MODELS = ['qwen2.5:3b', 'qwen2.5:1.5b'];

// Pinned ComfyUI release — update this when testing against a newer version.
// Using a tag prevents a master-HEAD breakage from silently affecting new installs.
const ENGINE_VERSION = '0.3.12';
/**
 * ComfyUI names its Python packages without versions, so a new release of one of them can break a new
 * installation: in December 2026 `requests` was no longer among them. Everybody gets the packages as they
 * were on the day this was tested. After a change, run scripts/check-engine.mjs.
 */
const PACKAGES_FROM = '2026-12-25T00:00:00Z';
const MORE_PACKAGES = ['requests'];
/**
 * What pip finds by itself for Windows draws on the processor only, many times slower than an NVIDIA card.
 * PyTorch has its own files for the cards. 2.11 is the last version with files for all of them.
 */
const CARD_URL = 'https://download.pytorch.org/whl';
const CARD_PARTS = ['torch-2.11.0', 'torchvision-0.26.0', 'torchaudio-2.11.0'];
/** Lies in the ComfyUI folder until everything in it is installed. */
const UNFINISHED = '.imagginary-unfinished';

// ── Helpers, also used by the main process ───────────────────────────────────

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

/** True if something answers HTTP requests there within three seconds. */
export async function isPortOpen(port, urlPath = '/') {
  try {
    const r = await fetch(`http://127.0.0.1:${port}${urlPath}`, { signal: AbortSignal.timeout(3000) });
    await r.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** The first ComfyUI folder found, or null. */
export function findComfyUIPath(home = os.homedir()) {
  const candidates = WIN
    ? [path.join(home, 'ComfyUI'), path.join(home, 'comfyui'), 'C:\\ComfyUI']
    : [path.join(home, 'ComfyUI'), path.join(home, 'comfyui'), path.join(home, 'Applications', 'ComfyUI'), '/opt/ComfyUI'];
  return candidates.find((p) => fs.existsSync(path.join(p, 'main.py'))) ?? null;
}

/**
 * Downloads a file. Follows redirects, continues where an earlier try stopped, and fails
 * when nothing arrives for a while instead of waiting forever.
 */
export async function streamDownload(url, destPath, onProgress = () => {}, { signal, stallMs = 60_000 } = {}) {
  const partial = `${destPath}.download`;
  const have = fs.existsSync(partial) ? fs.statSync(partial).size : 0;

  const get = (u, hops = 0) => new Promise((resolve, reject) => {
    if (hops > 5) return reject(new Error('Too many redirects'));
    // Node's shared agent gives up after 5 seconds without a connection, which is too soon for a weak one.
    const req = (u.startsWith('https') ? https : http).get(u, { signal, agent: false, headers: have ? { Range: `bytes=${have}-` } : {} }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).href, hops + 1));
      }
      resolve(res);
    });
    req.setTimeout(stallMs, () => req.destroy(new Error('The download stopped. Check your internet connection and try again.')));
    req.on('error', reject);
  });

  const res = await get(url);
  if (res.statusCode === 416 && have) { // the partial file does not fit any more: start again
    res.resume();
    fs.unlinkSync(partial);
    return streamDownload(url, destPath, onProgress, { signal, stallMs });
  }
  if (res.statusCode !== 200 && res.statusCode !== 206) {
    res.resume();
    throw new Error(`Download failed (${res.statusCode}). Check your internet connection and try again.`);
  }
  const resumed = res.statusCode === 206;
  const length = parseInt(res.headers['content-length'] || '0', 10);
  const total = length ? length + (resumed ? have : 0) : 0;
  let downloaded = resumed ? have : 0;
  res.on('data', (chunk) => { downloaded += chunk.length; onProgress(downloaded, total); });
  await pipeline(res, fs.createWriteStream(partial, { flags: resumed ? 'a' : 'w' }));
  if (total && downloaded !== total) throw new Error('The download is incomplete. Please try again.');
  fs.renameSync(partial, destPath);
}

/** Reads the header of a .safetensors file and compares the size it describes with the real one. */
export function isCompleteModel(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(8);
    if (fs.readSync(fd, head, 0, 8, 0) !== 8) return false;
    const length = Number(head.readBigUInt64LE());
    if (length > 100e6 || 8 + length > size) return false; // an error page, or cut off
    const json = Buffer.alloc(length);
    fs.readSync(fd, json, 0, length, 8);
    const ends = Object.values(JSON.parse(json.toString('utf8'))).map((t) => t.data_offsets?.[1] ?? 0);
    return 8 + length + Math.max(0, ...ends) === size;
  } catch {
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

// Packaged macOS apps get a minimal PATH without Homebrew and user installs.
const PATHS = WIN
  ? process.env.PATH || ''
  : ['/opt/homebrew/bin', '/usr/local/bin', '/opt/anaconda3/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', process.env.PATH || ''].join(':');

function pythonCandidates(home) {
  return WIN
    ? [
        ...['311', '312', '310'].map((v) => path.join(home, 'AppData', 'Local', 'Programs', 'Python', `Python${v}`, 'python.exe')),
        'C:\\Python311\\python.exe', 'C:\\Python312\\python.exe', 'python.exe', 'python3.exe',
      ]
    : [
        '/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/opt/anaconda3/bin/python3',
        ...['3.13', '3.12', '3.11', '3.10', '3.9'].map((v) => `/Library/Frameworks/Python.framework/Versions/${v}/bin/python3`),
        '/usr/bin/python3',
      ];
}

/**
 * Reads "compute capability, driver" of each card, as nvidia-smi writes it, and names the files that fit:
 * cu128 from the GTX 16 and RTX 20 series on (7.5), cu126 back to the GTX 750 (5.0). Older drivers run neither.
 */
export function cardBuild(text) {
  const cards = text.split('\n').map((l) => l.split(',').map(parseFloat)).filter(([compute, driver]) => compute >= 5 && driver >= 528);
  if (!cards.length) return null;
  return Math.max(...cards.map(([compute]) => compute)) >= 7.5 ? 'cu128' : 'cu126';
}

async function nvidiaCard() {
  if (process.platform === 'darwin' || process.arch !== 'x64') return null;
  const ask = (command) => new Promise((resolve) => execFile(command, ['--query-gpu=compute_cap,driver_version', '--format=csv,noheader'],
    { timeout: 15_000, windowsHide: true }, (err, out) => resolve(err ? '' : out)));
  return cardBuild(await ask('nvidia-smi') || (WIN ? await ask(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe')) : ''));
}

/** Whether the engine in this folder has only the parts that draw on the processor. */
function withoutCard(dir) {
  const lib = path.join(dir, 'venv', WIN ? 'Lib' : 'lib');
  try {
    const roots = WIN ? [lib] : fs.readdirSync(lib).map((d) => path.join(lib, d));
    return roots.some((r) => {
      const file = path.join(r, 'site-packages', 'torch', 'version.py');
      return fs.existsSync(file) && /^cuda\b.*=\s*None/m.test(fs.readFileSync(file, 'utf8'));
    });
  } catch { return false; }
}

/**
 * On a Mac, ComfyUI's own shortcut for attention runs out of number range: with PyTorch 2.8, which Apple's
 * Python 3.9 gets, every picture was black, and with 2.11 some. It knows the remedy but uses it only up to macOS 15.2.
 */
const MAC_OPTIONS = process.platform === 'darwin' ? ['--force-upcast-attention'] : [];

/** Prints True if a small calculation on the card comes out right, not only if there is a card. */
const TRY_CARD = `import torch
def ok(d):
    try: return float((torch.ones(2, device=d) * 2).sum()) == 4.0
    except Exception: return False
print(ok("cuda") or (hasattr(torch, "xpu") and ok("xpu")))`;

/** Moves the files of one folder into another, and leaves out those that are there already. */
function moveFiles(from, to) {
  for (const entry of fs.existsSync(from) ? fs.readdirSync(from, { withFileTypes: true }) : []) {
    const [a, b] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) moveFiles(a, b);
    else if (!fs.existsSync(b)) { fs.mkdirSync(to, { recursive: true }); fs.renameSync(a, b); }
  }
}

/**
 * Whether opening the app may download what is missing, several gigabytes. Pro and Studio draw in
 * the cloud, so they only get it when they ask. `choice` is what the user pressed: true for
 * "Set up", false for "Stop", undefined if neither.
 */
export function fetchMissing({ choice, licensed, done }) {
  return !done && (choice ?? !licensed);
}

/** An error whose text is written for the user. Anything else is replaced by a general message. */
class SetupError extends Error {}

// ── The setup ────────────────────────────────────────────────────────────────

/**
 * @param onChange called with the state each time it changes:
 *   phase    'off' (not used) | 'working' | 'ready' | 'needed' (parts missing, nothing asked) | 'failed'
 *   part     the part it is busy with, 1 to 3 in `step`
 *   message  what is happening, for the user
 *   percent  of this part, or null when that is unknown
 *   error    why it failed, for the user
 *   download whether missing parts are being downloaded, or were when it failed
 *   card     this computer has an NVIDIA card that the engine can use: more to download
 *   faster   'loading' while the part for the card is downloaded for an engine that runs without it,
 *            'ready' when it is there and used from the next start on, otherwise null
 */
export function createLocalSetup({
  resourcesPath, onChange = () => {}, log = console.log,
  home = os.homedir(), temp = os.tmpdir(),
  ports = { reader: 11434, engine: 8188 },
  modelUrl = MODEL_URL,
  engineUrl = `https://github.com/comfyanonymous/ComfyUI/archive/refs/tags/v${ENGINE_VERSION}.${WIN ? 'zip' : 'tar.gz'}`,
  cardUrl = CARD_URL,
  graphicsCard = nvidiaCard,
  pythons = pythonCandidates(home),
  ollama = 'ollama',
  freeBytes = async () => { const s = await fs.promises.statfs(home); return s.bavail * s.bsize; },
  times = {},
}) {
  const wait = { poll: 1000, readerStart: 30_000, engineStart: 300_000, stall: 60_000, retry: 3000, update: 250, ...times };
  const env = { ...process.env, PATH: PATHS, HOME: home, PIP_DISABLE_PIP_VERSION_CHECK: '1' };
  const reader = (p) => `http://127.0.0.1:${ports.reader}${p}`;

  let state = { phase: 'off', part: null, step: 0, message: '', percent: null, error: null, download: false, card: false, faster: null };
  let current = null;          // { stopper, promise, download }
  let faster = null;           // { stopper, promise }: getFaster
  let card = null;             // the files that fit the card, see cardBuild
  let brokenEngine = null;     // a ComfyUI folder that would not start: installed again on the next try
  const services = { reader: null, engine: null };

  const change = (patch) => { state = { ...state, ...patch }; onChange(state); };
  let saidAt = 0;
  const say = (message, percent = null) => {
    const onlyNumbers = message.replace(/[\d,]+/g, '#') === state.message.replace(/[\d,]+/g, '#');
    if (onlyNumbers && (message === state.message || Date.now() - saidAt < wait.update)) return; // the window needs no 50 updates a second
    saidAt = Date.now();
    change({ message, percent });
  };
  const megabytes = (n) => Math.round(n / 1024 / 1024).toLocaleString('en-US');

  async function needSpace(gb) {
    const free = await freeBytes().catch(() => Infinity);
    if (free < gb * GB) {
      throw new SetupError(`The next part needs about ${gb} GB of free space, and this computer has ${(free / GB).toFixed(1)} GB left. Free up some space and try again.`);
    }
  }

  /**
   * Repeats a download until it works. `progress` returns how far it got: as long as that grows it never gives up,
   * and without any progress after six tries in about three minutes.
   */
  async function persist(what, signal, attempt, progress = () => 0) {
    const pauses = [1, 3, 10, 20, 20];
    for (let failed = 0, best = progress(); ;) {
      try { return await attempt(); } catch (e) {
        if (signal.aborted || e instanceof SetupError) throw e;
        const now = progress();
        if (now > best) { best = now; failed = 0; }
        failed++;
        log(`[setup] ${what}, failed ${failed} times: ${e.message}`);
        if (failed > pauses.length) throw e;
        await sleep(wait.retry * pauses[failed - 1], signal);
      }
    }
  }
  const sizeOf = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };

  /** Runs a program to its end. Its output goes to the log. */
  function run(command, args, { cwd, signal, more, onLine = () => {} } = {}) {
    return new Promise((resolve, reject) => {
      const p = spawn(command, args, { cwd, env: more ? { ...env, ...more } : env, signal, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const s of [p.stdout, p.stderr]) {
        s.on('data', (d) => { for (const line of d.toString().split('\n')) if (line.trim()) { log(`[setup] ${line.trimEnd()}`); onLine(line.trim()); } });
      }
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} ended with ${code}`))));
    });
  }

  /**
   * Unpacks a zip on Windows. Not with Expand-Archive: next to a newer PowerShell it loads that
   * one's module and fails. The paths go through the environment, so any name is fine in them.
   */
  async function unzip(zip, into, signal) {
    const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
    const script = "$ErrorActionPreference = 'Stop'; [void][Reflection.Assembly]::LoadWithPartialName('System.IO.Compression.FileSystem'); [IO.Compression.ZipFile]::ExtractToDirectory($env:ZIP_FILE, $env:ZIP_INTO)";
    try {
      await run(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { signal, more: { ZIP_FILE: zip, ZIP_INTO: into } });
    } catch (err) {
      if (signal?.aborted) throw err;
      log(`[setup] unpacking with tar instead: ${err.message}`); // its zip support differs between versions
      await run(path.join(system, 'tar.exe'), ['-xf', zip, '-C', into], { signal });
    }
  }

  const works = (command) => new Promise((resolve) => execFile(command, ['--version'], { timeout: 8000, env }, (err) => resolve(!err)));
  async function firstWorking(commands) {
    for (const c of commands) if (await works(c)) return c;
    return null;
  }

  /** Starts a program that keeps running, and waits until it answers. Fails at once if it ends. */
  async function startService(name, command, args, options, urlPath, ms, signal) {
    let ended = null;
    const p = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    services[name] = p;
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => log(`[${name}] ${d.toString().trim()}`));
    p.on('error', (e) => { ended = e; });
    p.on('exit', (code) => { ended ??= new Error(`ended with ${code}`); if (services[name] === p) services[name] = null; });
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (await isPortOpen(ports[name], urlPath)) return;
      if (ended) throw ended;
      await sleep(wait.poll, signal);
    }
    p.kill();
    throw new Error('did not answer in time');
  }

  // ── 1. The reader ──────────────────────────────────────────────────────────

  async function readerModels() {
    try {
      const r = await fetch(reader('/api/tags'), { signal: AbortSignal.timeout(5000) });
      return ((await r.json()).models ?? []).map((m) => m.name);
    } catch { return []; }
  }

  async function pullReader(model, signal, onBytes) {
    const stalled = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stalled.abort(new Error('nothing arrives any more')), wait.stall); };
    alive();
    try {
      const r = await fetch(reader('/api/pull'), { method: 'POST', body: JSON.stringify({ model, stream: true }), signal: AbortSignal.any([signal, stalled.signal]) });
      if (!r.ok) throw new Error(`answered ${r.status}`);
      let rest = '';
      const decoder = new TextDecoder();
      for await (const chunk of r.body) {
        alive();
        const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
        rest = lines.pop();
        for (const line of lines.filter((l) => l.trim())) {
          const o = JSON.parse(line);
          if (o.error) throw new Error(o.error);
          // The model comes in several files; only the big one is worth showing.
          if (o.total > 50e6) {
            onBytes(o.completed ?? 0);
            say(`Downloading the script reader: ${megabytes(o.completed ?? 0)} of ${megabytes(o.total)} MB`, Math.round(((o.completed ?? 0) / o.total) * 100));
          }
        }
      }
    } finally { clearTimeout(timer); }
  }

  async function setUpReader({ download, signal }) {
    if (!await isPortOpen(ports.reader, '/api/tags')) {
      // Without models here it has nothing to do yet.
      if (!download && !fs.existsSync(path.join(home, '.ollama', 'models'))) return false;
      const bundled = path.join(resourcesPath, 'bin', WIN ? 'ollama.exe' : 'ollama');
      const program = fs.existsSync(bundled) ? bundled : ollama; // the Linux app comes without it
      const more = WIN ? { OLLAMA_RUNNERS_DIR: path.join(resourcesPath, 'bin', 'lib', 'ollama') } : {};
      try {
        await startService('reader', program, ['serve'], { env: { ...env, ...more, OLLAMA_HOST: `127.0.0.1:${ports.reader}` } }, '/api/tags', wait.readerStart, signal);
      } catch (e) {
        if (signal.aborted) throw e;
        if (e.code === 'ENOENT') {
          if (!download) return false;
          throw new SetupError('Reading shots on this computer needs Ollama. Install it from ollama.com, then press Try again.');
        }
        log(`[setup] the reader did not start: ${e.message}`);
        throw new SetupError('The script reader did not start. Press Try again, or restart Imagginary.');
      }
    }
    if ((await readerModels()).some((m) => KNOWN_READERS.test(m))) return true;
    if (!download) return false;

    await needSpace(3);
    for (const model of READER_MODELS) {
      let bytes = 0;
      try {
        await persist(model, signal, async () => {
          say('Downloading the script reader');
          await pullReader(model, signal, (n) => { bytes = Math.max(bytes, n); });
          if (!(await readerModels()).includes(model)) throw new Error('it is not there after the download');
        }, () => bytes);
        return true;
      } catch (e) { if (signal.aborted) throw e; }
    }
    throw new SetupError('The script reader could not be downloaded. Check your internet connection and try again.');
  }

  // ── 2. The engine ──────────────────────────────────────────────────────────

  /** Windows has no Python of its own: this gets the small official one, with pip and virtualenv. */
  async function windowsPython(signal) {
    const dir = path.join(home, 'AppData', 'Roaming', 'Imagginary', 'python');
    const exe = path.join(dir, 'python.exe');
    const done = path.join(dir, 'ready');
    // Older versions of the app left no mark; what they installed is recognised by its virtualenv.
    if (fs.existsSync(exe) && (fs.existsSync(done) || fs.existsSync(path.join(dir, 'Lib', 'site-packages', 'virtualenv')))) return exe;

    say('Setting up Python');
    const zip = path.join(temp, 'python-embed.zip');
    await streamDownload('https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip', zip, undefined, { signal, stallMs: wait.stall });
    fs.mkdirSync(dir, { recursive: true });
    await unzip(zip, dir, signal);
    fs.rmSync(zip, { force: true });
    // The embeddable package cannot import installed packages until this line is switched on.
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('._pth'))) {
      const p = path.join(dir, f);
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('#import site', 'import site'));
    }
    fs.mkdirSync(path.join(dir, 'Lib', 'site-packages'), { recursive: true });
    const pip = path.join(temp, 'get-pip.py');
    await streamDownload('https://bootstrap.pypa.io/get-pip.py', pip, undefined, { signal, stallMs: wait.stall });
    await run(exe, [pip], { signal });
    fs.rmSync(pip, { force: true });
    await run(exe, ['-m', 'pip', 'install', 'virtualenv'], { signal }); // it lacks what `venv` needs
    fs.writeFileSync(done, '');
    return exe;
  }

  /** Unpacks ComfyUI next to its place first, so a broken download never looks like an installation. */
  async function unpackEngine(dir, signal) {
    const archive = path.join(temp, `comfyui-${ENGINE_VERSION}.${WIN ? 'zip' : 'tar.gz'}`);
    const unpacked = path.join(home, `ComfyUI-${ENGINE_VERSION}`);
    await persist('the engine', signal, () => streamDownload(engineUrl, archive, (n) => say(`Downloading the drawing engine: ${megabytes(n)} MB`), { signal, stallMs: wait.stall }), () => sizeOf(`${archive}.download`));
    fs.rmSync(unpacked, { recursive: true, force: true });
    if (WIN) await unzip(archive, home, signal);
    else await run('tar', ['-xzf', archive, '-C', home], { signal });
    fs.rmSync(archive, { force: true });
    fs.writeFileSync(path.join(unpacked, UNFINISHED), 'Imagginary is still installing this folder.\n');
    // A folder without ComfyUI in it may still hold models or somebody's own files: the models
    // move along, the rest stays next to it. Nothing is deleted.
    const old = `${dir}-old-${Date.now()}`;
    if (fs.existsSync(dir)) fs.renameSync(dir, old);
    fs.renameSync(unpacked, dir);
    moveFiles(path.join(old, 'models'), path.join(dir, 'models'));
  }

  const venvPython = (dir) => path.join(dir, 'venv', WIN ? 'Scripts' : 'bin', WIN ? 'python.exe' : 'python3');

  // The part for the graphics card lies in the engine's folder until it is installed.
  const isCardFile = (name) => /^torch.*\+cu\d+-.*\.whl$/.test(name);

  /** Downloads the part for the graphics card. Returns false if there is none for this Python. */
  async function getCardFiles(dir, inVenv, signal) {
    const tag = await new Promise((resolve) => execFile(inVenv, ['-c', 'import sys; print("cp%d%d" % sys.version_info[:2])'], { timeout: 30_000, env }, (err, out) => resolve(err ? '' : out.trim())));
    if (!/^cp31[0-4]$/.test(tag)) return false;
    for (const part of CARD_PARTS) {
      const name = `${part}+${card}-${tag}-${tag}-${WIN ? 'win_amd64' : 'manylinux_2_28_x86_64'}.whl`;
      const file = path.join(dir, name);
      if (fs.existsSync(file)) continue;
      await persist(name, signal, () => streamDownload(`${cardUrl}/${card}/${encodeURIComponent(name)}`, file, (n, total) => say(
        `Downloading the part for your graphics card: ${megabytes(n)}${total ? ` of ${megabytes(total)}` : ''} MB`, total ? Math.round((n / total) * 100) : null), { signal, stallMs: wait.stall }), () => sizeOf(`${file}.download`));
    }
    return true;
  }

  /** Installs that part, if all of it is there. The files are gone afterwards, also if one of them was damaged. */
  async function useCardFiles(dir, inVenv, signal) {
    const files = fs.readdirSync(dir).filter(isCardFile);
    if (files.length !== CARD_PARTS.length) return;
    say('Preparing the drawing engine for your graphics card');
    try { await run(inVenv, ['-m', 'pip', 'install', '--no-index', '--no-deps', ...files.map((f) => `./${f}`)], { cwd: dir, signal }); } catch (e) {
      if (!signal.aborted) for (const f of files) fs.rmSync(path.join(dir, f), { force: true });
      throw e;
    }
    for (const f of files) fs.rmSync(path.join(dir, f), { force: true });
  }

  async function installEngine(dir, signal) {
    say('Installing the drawing engine');
    await needSpace(card ? 9 : 4);
    const python = await firstWorking(pythons) ?? (WIN ? await windowsPython(signal) : null);
    if (!python) {
      throw new SetupError(process.platform === 'darwin'
        ? 'The drawing engine needs Python. Install it from python.org, then press Try again.'
        : 'The drawing engine needs Python 3 with the venv package. Install both, then press Try again.');
    }
    if (!fs.existsSync(path.join(dir, 'main.py'))) await unpackEngine(dir, signal);
    else fs.writeFileSync(path.join(dir, UNFINISHED), 'Imagginary is still installing this folder.\n');

    // Its own Python environment, so nothing else on this computer changes.
    const venv = path.join(dir, 'venv');
    const inVenv = venvPython(dir);
    if (!await works(inVenv)) await run(python, ['-m', WIN && python.includes('Imagginary') ? 'virtualenv' : 'venv', venv], { signal });
    let dated = true;
    const pip = (...args) => run(inVenv, ['-m', 'pip', 'install', '--retries', '10', '--timeout', '60', ...args], {
      cwd: dir, signal,
      onLine: (line) => {
        const name = line.match(/^(?:Collecting|Downloading) ([A-Za-z0-9_.]+?)(?:[-=<>! ]|$)/)?.[1];
        if (name) say(`Installing the drawing engine: ${name}`);
        else if (/^Installing collected/.test(line)) say('Installing the drawing engine: almost done');
        else if (/no such option|upload.?time/i.test(line)) dated = false;
      },
    });
    const packages = ['-r', 'requirements.txt', ...MORE_PACKAGES];
    // Choosing packages by date needs pip 26, which an old Python does not get: then the newest ones have to do.
    await pip('--upgrade', 'pip>=26').catch((e) => { if (signal.aborted) throw e; });
    // First, so that pip keeps it and only adds what it needs.
    if (card && await getCardFiles(dir, inVenv, signal)) await persist('the part for the card', signal, async () => {
      await getCardFiles(dir, inVenv, signal);
      await useCardFiles(dir, inVenv, signal);
    });
    // What is downloaded completely is not fetched again at the next try.
    await persist('its packages', signal, () => pip(...(dated ? ['--uploaded-prior-to', PACKAGES_FROM] : []), ...packages));
    fs.rmSync(path.join(dir, UNFINISHED), { force: true });
  }

  async function setUpEngine({ download, signal }) {
    if (await isPortOpen(ports.engine, '/system_stats')) return true;

    let dir = findComfyUIPath(home);
    const own = path.join(home, 'ComfyUI');
    let fresh = false;
    if (download) {
      card = await graphicsCard();
      change({ card: !!card });
    }
    const unfinished = dir && fs.existsSync(path.join(dir, UNFINISHED));
    if (!dir || unfinished || (download && brokenEngine === own && dir === own)) {
      if (!download) return false;
      dir ??= own;
      try { await installEngine(dir, signal); } catch (e) {
        if (signal.aborted || e instanceof SetupError) throw e;
        log(`[setup] the engine was not installed: ${e.message}`);
        throw new SetupError('The drawing engine could not be installed. Check your internet connection and try again.');
      }
      brokenEngine = null;
      fresh = true;
    } else if (dir === own) {
      // Downloaded by getFaster. Without it the engine draws as before.
      await useCardFiles(own, venvPython(own), signal).catch((e) => { if (signal.aborted) throw e; log(`[setup] the part for the card was not installed: ${e.message}`); });
    }

    say('Starting the drawing engine');
    const python = await firstWorking([venvPython(dir), path.join(dir, 'venv', 'bin', 'python'), ...pythons]);
    if (!python) throw new SetupError('The drawing engine needs Python, and it was not found. Press Try again to install it anew.');
    // Without a graphics card it can use, ComfyUI has to be told to use the processor. Only on a Mac it finds out itself.
    const cpu = process.platform !== 'darwin' && !await new Promise((resolve) => {
      execFile(python, ['-c', TRY_CARD], { timeout: 180_000, env }, (err, out) => resolve(!err && out.trim() === 'True')); // the first time a virus scanner reads all of it
    });
    if (process.platform !== 'darwin') log(`[setup] draws on ${cpu ? 'the processor' : 'the graphics card'}`);
    try {
      await startService('engine', python, ['main.py', '--port', String(ports.engine), '--preview-method', 'none', '--listen', '127.0.0.1', ...(cpu ? ['--cpu'] : []), ...MAC_OPTIONS],
        { cwd: dir, env }, '/system_stats', wait.engineStart, signal);
    } catch (e) {
      if (signal.aborted) throw e;
      brokenEngine = dir;
      log(`[setup] the engine did not start: ${e.message}`);
      if (download && dir === own && !fresh) return setUpEngine({ download, signal }); // installs it anew, once
      throw new SetupError(dir === own
        ? 'The drawing engine did not start. Press Try again to repair it.'
        : `ComfyUI in ${dir} did not start. Start it yourself to see why, then press Try again.`);
    }
    return true;
  }

  // ── 3. The drawing model ───────────────────────────────────────────────────

  /** What the running engine offers. */
  async function engineModels() {
    try {
      const r = await fetch(`http://127.0.0.1:${ports.engine}/object_info/CheckpointLoaderSimple`, { signal: AbortSignal.timeout(10_000) });
      return (await r.json()).CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] ?? [];
    } catch { return []; }
  }

  /** Error pages that an older version saved under the name of a model. */
  function removeErrorPages(folder) {
    for (const f of fs.existsSync(folder) ? fs.readdirSync(folder).filter((n) => n.endsWith('.safetensors')) : []) {
      try {
        const fd = fs.openSync(path.join(folder, f), 'r');
        const first = Buffer.alloc(1);
        try { fs.readSync(fd, first, 0, 1, 0); } finally { fs.closeSync(fd); }
        if (first[0] === 0x3c) { fs.unlinkSync(path.join(folder, f)); log(`[setup] removed ${f}: it is an error page, not a model`); }
      } catch (e) { log(`[setup] could not look at ${f}: ${e.message}`); }
    }
  }

  async function setUpModel({ download, signal }) {
    const dir = findComfyUIPath(home);
    const folder = dir && path.join(dir, 'models', 'checkpoints');
    if (folder) removeErrorPages(folder);
    const found = [...await engineModels(), ...(folder && fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => /\.(safetensors|ckpt)$/.test(f)) : [])];
    // Somebody's own model is used as it is. A new user also gets the one the app is made for.
    if (found.some((f) => KNOWN_MODELS.test(f)) || (found.length && !download)) return true;
    if (!download) return false;
    if (!dir) {
      if (await isPortOpen(ports.engine, '/system_stats')) throw new SetupError('ComfyUI is running but has no drawing model. Put one into its folder models/checkpoints, then press Try again.');
      return false; // the engine is missing, which is reported already
    }

    await needSpace(3);
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, MODEL_FILENAME);
    const checking = `${file}.checking`; // the engine must not see it before it is complete
    // Continue what an older version of the app began.
    if (fs.existsSync(`${file}.download`) && !fs.existsSync(`${checking}.download`)) fs.renameSync(`${file}.download`, `${checking}.download`);
    try {
      await persist('the drawing model', signal, async () => {
        say('Downloading the drawing model');
        await streamDownload(modelUrl, checking, (n, total) => say(
          `Downloading the drawing model: ${megabytes(n)}${total ? ` of ${megabytes(total)}` : ''} MB`, total ? Math.round((n / total) * 100) : null), { signal, stallMs: wait.stall });
        if (!isCompleteModel(checking)) {
          fs.rmSync(checking, { force: true });
          throw new Error('the file is not a complete model');
        }
      }, () => sizeOf(`${checking}.download`));
    } catch (e) {
      if (signal.aborted) throw e;
      throw new SetupError('The drawing model could not be downloaded. Check your internet connection and try again. It continues where it stopped.');
    }
    fs.renameSync(checking, file);
    return true;
  }

  // ── All three ──────────────────────────────────────────────────────────────

  async function work(download, signal) {
    const ready = [];
    let error = null;
    change({ phase: 'working', error: null, download });
    const parts = [
      ['reader', setUpReader, 'Starting the script reader'],
      ['engine', setUpEngine, 'Starting the drawing engine'],
      ['model', setUpModel, 'Looking for the drawing model'],
    ];
    for (const [i, [part, setUp, message]] of parts.entries()) {
      change({ part, step: i + 1, message, percent: null });
      try {
        if (await setUp({ download, signal })) ready.push(part);
      } catch (e) {
        if (signal.aborted) break;
        if (!(e instanceof SetupError)) log(`[setup] ${part}: ${e.stack}`);
        // One part in trouble does not hold up the others: less is left to do at the next try.
        error ??= e instanceof SetupError ? e.message : 'Something went wrong while setting this up. Please try again.';
      }
    }
    const phase = signal.aborted ? 'needed' : ready.length === 3 ? 'ready' : error ? 'failed' : 'needed';
    change({ phase, part: null, step: 0, message: '', percent: null, error: phase === 'failed' ? error : null, download: phase === 'failed' && download });
    return state;
  }

  async function loadCardFiles(signal) {
    const own = path.join(home, 'ComfyUI');
    if (findComfyUIPath(home) !== own || !withoutCard(own)) return;
    card = await graphicsCard();
    if (!card || (await freeBytes().catch(() => Infinity)) < 9 * GB || signal.aborted) return;
    change({ card: true, faster: 'loading', message: '', percent: null });
    let there = false;
    try { there = await getCardFiles(own, venvPython(own), signal); } catch (e) { log(`[setup] the part for the card: ${e.message}`); }
    change({ faster: there ? 'ready' : null, message: '', percent: null });
  }

  const setup = {
    state: () => state,

    /**
     * For an engine that was installed without the part for the graphics card: downloads it while the
     * engine goes on drawing. Windows cannot replace files that are in use, so the next start installs it.
     */
    getFaster() {
      if (!current && !faster) {
        const stopper = new AbortController();
        const mine = { stopper };
        faster = mine;
        mine.promise = loadCardFiles(stopper.signal).finally(() => { if (faster === mine) faster = null; });
      }
      return faster?.promise;
    },

    /** Starts what is installed. With `download` it also gets what is missing. */
    async start({ download = false } = {}) {
      if ((current && download && !current.download) || faster) await setup.stop();
      if (!current) {
        const stopper = new AbortController();
        const mine = { stopper, download };
        current = mine;
        mine.promise = work(download, stopper.signal).finally(() => { if (current === mine) current = null; });
      }
      return current.promise;
    },

    /** Stops downloading and installing. Parts that run already keep running. */
    async stop() {
      const running = [current, faster].filter(Boolean);
      for (const r of running) r.stopper.abort(new Error('stopped'));
      await Promise.all(running.map((r) => r.promise));
    },

    /** For when the app closes. */
    quit() {
      for (const r of [current, faster]) r?.stopper.abort(new Error('the app closes'));
      for (const p of Object.values(services)) p?.kill();
    },
  };
  return setup;
}
