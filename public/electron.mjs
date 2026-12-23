import * as electronAPI from 'electron/main';
const { app, BrowserWindow, ipcMain, dialog, shell, session, net: electronNet } = electronAPI;
import updaterPkg from 'electron-updater';
const { autoUpdater } = updaterPkg;
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import net from 'node:net';
import { createHmac, timingSafeEqual } from 'node:crypto';
import ElectronStore from 'electron-store';
import { createCloudClient } from './cloudClient.mjs';
import { registerCloudHandlers } from './cloudHandlers.mjs';
import { registerVoiceHandlers } from './voice.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── Runtime config (written by CI from GitHub Secrets, bundled in resources/) ─
// Holds only public values: checkout links, the backend address and its public key.
// Provider keys (Fal, Gemini, …) belong in the Supabase function secrets, never here.
// Falls back to process.env for local dev (set via shell or .env loader).
let _runtimeConfig = {};
try {
  const _cfgCandidates = [
    path.join(__dirname, '..', 'resources', 'config.json'),                        // packaged app
    path.join(process.resourcesPath ?? '', 'config.json'),                         // extraResources root
    path.join(__dirname, '..', '..', 'resources', 'config.json'),                  // dev tree
  ];
  for (const _p of _cfgCandidates) {
    if (fs.existsSync(_p)) { _runtimeConfig = JSON.parse(fs.readFileSync(_p, 'utf8')); break; }
  }
} catch { /* missing in dev — process.env fallback used below */ }
/** Read key from bundled config first, fall back to process.env. */
function _cfg(key) { return _runtimeConfig[key] || process.env[key] || ''; }

// ── Debug log file ──────────────────────────────────────────────────────────
const _logDir = process.platform === 'win32'
  ? path.join(os.homedir(), 'AppData', 'Roaming', 'Imagginary')
  : path.join(os.homedir(), 'Library', 'Application Support', 'Imagginary');
try { fs.mkdirSync(_logDir, { recursive: true }); } catch { /* ignore */ }
const _logStream = fs.createWriteStream(path.join(_logDir, 'debug.log'), { flags: 'a' });
const _origLog   = console.log.bind(console);
const _origWarn  = console.warn.bind(console);
const _origError = console.error.bind(console);
const _writeLine = (prefix, args) => {
  _logStream.write(`${new Date().toISOString()} ${prefix}${args.map(String).join(' ')}\n`);
};
console.log   = (...a) => { _writeLine('',        a); _origLog(...a);   };
console.warn  = (...a) => { _writeLine('[WARN] ', a); _origWarn(...a);  };
console.error = (...a) => { _writeLine('[ERR]  ', a); _origError(...a); };

// ── Service process handles (kept for graceful shutdown) ─────────────────────

let ollamaProcess = null;
let comfyuiProcess = null;
let mainWindow = null;
let pendingDeepLink = null;

// Result reported to the renderer via get-service-launch-status IPC
const serviceLaunchStatus = {
  autoStartAttempted: false,
  ollama: 'not-attempted',        // 'external' | 'started' | 'failed' | 'not-attempted'
  comfyui: 'not-attempted',       // same
  modelPresent: false,
  comfyuiInstallMessage: '',      // live status shown in WelcomeFlow while ComfyUI sets up
};

// ── Utility helpers ──────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Single HTTP GET — resolves on 2xx/3xx, rejects on error or 4xx/5xx. */
function httpGet(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

/** Returns true if the port is accepting HTTP requests within 3 seconds. */
async function isPortOpen(port, urlPath = '/') {
  try {
    await httpGet(`http://localhost:${port}${urlPath}`, 3000);
    return true;
  } catch {
    return false;
  }
}

/**
 * Polls until the port responds or timeoutMs elapses.
 * Returns true if the service came up in time.
 */
async function waitForPort(port, urlPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(port, urlPath)) return true;
    await sleep(1500);
  }
  return false;
}

/** Send a status/progress update to the loading window (no-op if it's closed). */
function sendLoadingUpdate(win, status, progress) {
  try {
    if (win && !win.isDestroyed()) {
      win.webContents.send('loading-update', { status, progress });
    }
  } catch { /* window may have been closed */ }
}

// ── Ollama auto-start ────────────────────────────────────────────────────────

function getOllamaBinary() {
  if (!app.isPackaged) return 'ollama'; // dev: use system ollama from PATH
  const ext = process.platform === 'win32' ? '.exe' : '';
  const bundled = path.join(process.resourcesPath, 'bin', `ollama${ext}`);
  if (fs.existsSync(bundled)) return bundled;
  // Fallback: system ollama in PATH (handles corrupt/missing bundled binary gracefully)
  console.warn('[Ollama] Bundled binary not found at', bundled, '— falling back to system ollama');
  return `ollama${ext}`;
}

async function startOllama(loadingWin) {
  sendLoadingUpdate(loadingWin, 'Checking Ollama…', 5);

  // Already running externally — use it.
  if (await isPortOpen(11434, '/api/tags')) {
    console.log('[Ollama] Already running externally.');
    serviceLaunchStatus.ollama = 'external';
    return true;
  }

  sendLoadingUpdate(loadingWin, 'Starting Ollama…', 10);
  console.log('[Ollama] Not running — attempting to start.');

  const binary = getOllamaBinary();

  // Verify binary exists (packaged) or trust PATH (dev)
  if (app.isPackaged && !fs.existsSync(binary)) {
    console.warn('[Ollama] Bundled binary not found at', binary);
    serviceLaunchStatus.ollama = 'failed';
    return false;
  }

  try {
    const ollamaEnv = { ...process.env, HOME: os.homedir() };
    if (process.platform === 'win32' && app.isPackaged) {
      ollamaEnv.OLLAMA_RUNNERS_DIR = path.join(process.resourcesPath, 'bin', 'lib', 'ollama');
    }
    ollamaProcess = spawn(binary, ['serve'], {
      stdio: 'pipe',
      detached: false,
      env: ollamaEnv,
    });

    ollamaProcess.stdout.on('data', (d) => console.log('[Ollama]', d.toString().trim()));
    ollamaProcess.stderr.on('data', (d) => console.log('[Ollama]', d.toString().trim()));
    ollamaProcess.on('error', (err) => console.error('[Ollama] spawn error:', err.message));

    sendLoadingUpdate(loadingWin, 'Waiting for Ollama to start…', 15);
    const ok = await waitForPort(11434, '/api/tags', 30_000);

    if (ok) {
      console.log('[Ollama] Started successfully.');
      serviceLaunchStatus.ollama = 'started';
      return true;
    } else {
      console.error('[Ollama] Timed out waiting for port 11434.');
      serviceLaunchStatus.ollama = 'failed';
      return false;
    }
  } catch (err) {
    console.error('[Ollama] Failed to start:', err.message);
    serviceLaunchStatus.ollama = 'failed';
    return false;
  }
}

// ── Ollama model ensure ──────────────────────────────────────────────────────

/** Returns true if `model` is present in Ollama's local model list. */
async function checkModelPresent(model) {
  const modelBase = model.split(':')[0];
  const tags = await new Promise((resolve) => {
    http.get('http://localhost:11434/api/tags', { timeout: 5000 }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
    }).on('error', () => resolve(null));
  });
  const models = tags?.models || [];
  return models.some((m) => m.name === model || m.name.startsWith(modelBase + ':'));
}

/**
 * Run one `ollama pull` attempt.
 * Parses NDJSON progress lines and streams MB progress to the loading screen.
 * Returns true if the process exited 0, false otherwise.
 */
const PULL_STALL_MS   = 45_000;   // kill if no bytes for 45 s
const PULL_CEILING_MS = 20 * 60_000; // hard cap per attempt: 20 min

function attemptPullOnce(loadingWin, model) {
  return new Promise((resolve) => {
    const binary = getOllamaBinary();
    const pull = spawn(binary, ['pull', model], {
      stdio: 'pipe',
      env: { ...process.env, HOME: os.homedir(), PATH: ENRICHED_PATH, OLLAMA_HOST: '127.0.0.1:11434' },
    });

    let buf = '';
    let done = false;

    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(stallTimer);
      clearTimeout(ceilingTimer);
      resolve(result);
    };

    // Stall detector — reset on every data event
    let stallTimer = setTimeout(() => {
      console.warn('[Ollama pull] Stalled — no data for 45 s. Killing process.');
      pull.kill();
      finish(false);
    }, PULL_STALL_MS);

    // Hard ceiling
    const ceilingTimer = setTimeout(() => {
      console.warn('[Ollama pull] Hard timeout (20 min). Killing process.');
      pull.kill();
      finish(false);
    }, PULL_CEILING_MS);

    const onData = (chunk) => {
      // Reset stall timer on every received byte
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        console.warn('[Ollama pull] Stalled — no data for 45 s. Killing process.');
        pull.kill();
        finish(false);
      }, PULL_STALL_MS);

      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop(); // keep trailing incomplete line
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        console.log('[Ollama pull]', line);
        try {
          const obj = JSON.parse(line);
          if (obj.total && obj.completed !== undefined) {
            const pct     = Math.round((obj.completed / obj.total) * 100);
            const mb      = Math.round(obj.completed / 1024 / 1024);
            const totalMb = Math.round(obj.total / 1024 / 1024);
            sendLoadingUpdate(
              loadingWin,
              `Downloading AI model: ${mb} MB of ${totalMb} MB`,
              25 + Math.round(pct * 0.28)
            );
          } else if (obj.status && !obj.total) {
            sendLoadingUpdate(loadingWin, `AI model: ${obj.status}`, 26);
          }
        } catch { /* plain-text line — already logged */ }
      }
    };

    pull.stdout.on('data', onData);
    pull.stderr.on('data', onData);
    pull.on('error', (err) => { console.error('[Ollama pull] spawn error:', err.message); finish(false); });
    pull.on('close', (code) => { console.log('[Ollama pull] exit code:', code); finish(code === 0); });
  });
}

/**
 * Ensure an Ollama model is present, pulling if necessary.
 * Tries PREFERRED_MODEL first, then silently falls back to FALLBACK_MODEL.
 * Only surfaces the Retry button after both have exhausted auto-retries.
 * Never returns until one model is confirmed present.
 */
async function ensureOllamaModel(loadingWin, preferredModel = 'qwen2.5:3b') {
  const FALLBACK_MODEL = 'qwen2.5:1.5b';
  const MAX_AUTO = 3;

  sendLoadingUpdate(loadingWin, 'Waiting for Ollama to initialise…', 21);

  // Ensure ~/.ollama/id_ed25519 exists before attempting any pull.
  // Only `ollama serve` generates this key — `ollama list` / `ollama pull` do not.
  // When an external server is already on 11434 we spin up the bundled binary on
  // a different port just long enough for it to write the key, then kill it.
  const ollamaKeyPath = path.join(os.homedir(), '.ollama', 'id_ed25519');
  if (app.isPackaged && !fs.existsSync(ollamaKeyPath)) {
    const ollamaBin = path.join(process.resourcesPath, 'bin', 'ollama');
    console.log('[Ollama] id_ed25519 missing — spawning temp serve on :11435 to init data dir…');
    const tempServe = spawn(ollamaBin, ['serve'], {
      env: { ...process.env, HOME: os.homedir(), OLLAMA_HOST: '127.0.0.1:11435' },
      stdio: 'ignore',
    });
    // Wait up to 5 s for the key to appear, then kill regardless
    const keyDeadlineInit = Date.now() + 5_000;
    while (!fs.existsSync(ollamaKeyPath) && Date.now() < keyDeadlineInit) {
      await sleep(200);
    }
    tempServe.kill();
    console.log(
      fs.existsSync(ollamaKeyPath)
        ? '[Ollama] id_ed25519 created — temp serve killed.'
        : '[Ollama] id_ed25519 still missing after 5 s — proceeding anyway.'
    );
  }

  // Wait for ~/.ollama/id_ed25519 — port open ≠ data dir ready on first run
  const keyDeadline = Date.now() + 15_000;
  while (!fs.existsSync(ollamaKeyPath) && Date.now() < keyDeadline) {
    await sleep(500);
  }
  console.log(
    fs.existsSync(ollamaKeyPath)
      ? '[Ollama] Data directory ready.'
      : '[Ollama] Data directory not ready after 15s — proceeding anyway.'
  );

  sendLoadingUpdate(loadingWin, 'Checking AI model…', 22);

  // Check if either model is already present — skip pull entirely
  if (await checkModelPresent(preferredModel)) {
    console.log(`[Ollama] Model ${preferredModel} already present.`);
    return true;
  }
  if (await checkModelPresent(FALLBACK_MODEL)) {
    console.log(`[Ollama] Fallback model ${FALLBACK_MODEL} already present.`);
    return true;
  }

  // tryPullModel — attempt MAX_AUTO pulls of a single model, return true on success
  async function tryPullModel(model, sizeHint) {
    let autoRetries = 0;
    while (autoRetries < MAX_AUTO) {
      console.log(`[Ollama] Pulling ${model} (attempt ${autoRetries + 1}/${MAX_AUTO})…`);
      sendLoadingUpdate(loadingWin, `Downloading AI model${sizeHint ? ' ' + sizeHint : ''}…`, 25);
      const pullOk = await attemptPullOnce(loadingWin, model);
      if (pullOk) {
        sendLoadingUpdate(loadingWin, 'Verifying AI model…', 53);
        if (await checkModelPresent(model)) {
          console.log(`[Ollama] Model ${model} verified in /api/tags.`);
          return true;
        }
        console.warn('[Ollama] Pull reported success but model absent from /api/tags.');
      }
      autoRetries++;
      if (autoRetries < MAX_AUTO) {
        const msg = `Download failed — retrying (${autoRetries + 1}/${MAX_AUTO})…`;
        console.warn('[Ollama]', msg);
        sendLoadingUpdate(loadingWin, msg, 25);
        await sleep(3000);
      }
    }
    return false;
  }

  // Outer loop — user-driven retries restart the full preferred→fallback cascade
  while (true) {
    // Try preferred model first
    const preferredOk = await tryPullModel(preferredModel, '(~4 GB, first launch)');
    if (preferredOk) return true;

    // Silently try the smaller fallback before bothering the user
    console.warn(`[Ollama] ${preferredModel} failed — trying fallback ${FALLBACK_MODEL}…`);
    sendLoadingUpdate(loadingWin, `Trying smaller model (${FALLBACK_MODEL}, ~1 GB)…`, 25);
    const fallbackOk = await tryPullModel(FALLBACK_MODEL, '(~1 GB)');
    if (fallbackOk) return true;

    // Both exhausted — show Retry button and wait for user
    console.error('[Ollama] Both models failed. Waiting for user retry.');
    if (loadingWin && !loadingWin.isDestroyed()) {
      loadingWin.webContents.send(
        'show-retry-button',
        'AI model download failed — check your internet connection and click Retry.'
      );
    }
    await new Promise((resolve) => ipcMain.once('retry-model-pull', resolve));

    if (loadingWin && !loadingWin.isDestroyed()) {
      loadingWin.webContents.send('hide-retry-button');
    }
    sendLoadingUpdate(loadingWin, 'Retrying AI model download…', 25);
    await sleep(1000);
  }
}

// ── ComfyUI auto-start ───────────────────────────────────────────────────────

/** Returns the first ComfyUI directory found, or null. */
async function findComfyUIPath() {
  const home = os.homedir();
  const candidates = process.platform === 'win32'
    ? [
        path.join(home, 'ComfyUI'),
        path.join(home, 'comfyui'),
        'C:\\ComfyUI',
      ]
    : [
        path.join(home, 'ComfyUI'),
        path.join(home, 'comfyui'),
        path.join(home, 'Applications', 'ComfyUI'),
        '/opt/ComfyUI',
      ];

  for (const p of candidates) {
    if (fs.existsSync(path.join(p, 'main.py'))) {
      console.log('[ComfyUI] Found installation at', p);
      return p;
    }
  }
  return null;
}

/** Returns true if a command is available on PATH. */
// Packaged Electron apps on macOS get a minimal launchd PATH (/usr/bin:/bin only).
// Homebrew (/opt/homebrew/bin) and user installs (/usr/local/bin) are not included.
// We build an enriched PATH and probe absolute candidate paths for tools.
const ENRICHED_PATH = process.platform === 'win32'
  ? [process.env.PATH || ''].join(';')
  : [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/opt/anaconda3/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
      process.env.PATH || '',
    ].join(':');

const GIT_CANDIDATES = process.platform === 'win32'
  ? [
      'C:\\Program Files\\Git\\bin\\git.exe',
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files (x86)\\Git\\bin\\git.exe',
      'git.exe',
    ]
  : [
      '/usr/bin/git',
      '/opt/homebrew/bin/git',
      '/usr/local/bin/git',
    ];

const PYTHON_CANDIDATES = process.platform === 'win32'
  ? [
      // Standard Python.org installer locations on Windows
      path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python311', 'python.exe'),
      path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python312', 'python.exe'),
      path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python310', 'python.exe'),
      'C:\\Python311\\python.exe',
      'C:\\Python312\\python.exe',
      'python.exe',
      'python3.exe',
    ]
  : [
      '/opt/homebrew/bin/python3',
      '/usr/local/bin/python3',
      '/opt/anaconda3/bin/python3',
      // Python.org framework installs
      '/Library/Frameworks/Python.framework/Versions/3.13/bin/python3',
      '/Library/Frameworks/Python.framework/Versions/3.12/bin/python3',
      '/Library/Frameworks/Python.framework/Versions/3.11/bin/python3',
      '/Library/Frameworks/Python.framework/Versions/3.10/bin/python3',
      '/Library/Frameworks/Python.framework/Versions/3.9/bin/python3',
      '/usr/bin/python3',
    ];

// Embedded Python location for Windows (set up automatically if no system Python found)
const WIN_PYTHON_DIR = path.join(os.homedir(), 'AppData', 'Roaming', 'Imagginary', 'python');
const WIN_PYTHON_EXE = path.join(WIN_PYTHON_DIR, 'python.exe');

/** Try each candidate path and return the first one that runs successfully. */
function findCommand(candidates) {
  return new Promise((resolve) => {
    let i = 0;
    function tryNext() {
      if (i >= candidates.length) return resolve(null);
      const cmd = candidates[i++];
      console.log('[findCommand] trying:', cmd);
      execFile(cmd, ['--version'], { timeout: 5000, env: { ...process.env, PATH: ENRICHED_PATH } }, (err) => {
        console.log(`[findCommand] ${cmd}: ${err ? 'not found — ' + err.code : 'OK'}`);
        if (!err) resolve(cmd);
        else tryNext();
      });
    }
    tryNext();
  });
}

/** Download a URL to a local file, following redirects. */
function httpsDownload(url, destPath) {
  return new Promise((resolve, reject) => {
    function get(u) {
      https.get(u, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume(); // drain and release the socket before following redirect
          return get(res.headers.location);
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`Model download failed (${res.statusCode}). Check your internet connection and try again.`));
        }
        const file = fs.createWriteStream(destPath);
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
        file.on('error', (e) => { fs.unlink(destPath, () => {}); reject(e); });
      }).on('error', reject);
    }
    get(url);
  });
}

/**
 * Ensure a working Python 3 binary is available on Windows.
 * If a system Python is found, returns its path immediately.
 * Otherwise downloads the Python 3.11 embeddable package, bootstraps pip,
 * and installs virtualenv — then returns the embedded python.exe path.
 * macOS: never called.
 */
async function ensureWindowsPython(setInstallMsg) {
  // Already set up from a previous launch
  if (fs.existsSync(WIN_PYTHON_EXE)) {
    console.log('[Python] Using cached embedded Python at', WIN_PYTHON_EXE);
    return WIN_PYTHON_EXE;
  }

  // Check for a system Python first (rare but possible)
  const systemPython = await findCommand(PYTHON_CANDIDATES);
  if (systemPython) {
    console.log('[Python] Found system Python at', systemPython);
    return systemPython;
  }

  // No Python found — download the embeddable package
  console.log('[Python] No system Python found — downloading embeddable Python 3.11…');
  setInstallMsg('Setting up Python…');

  const zipUrl = 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip';
  const zipPath = path.join(os.tmpdir(), 'python-embed.zip');

  await httpsDownload(zipUrl, zipPath);
  console.log('[Python] Downloaded embeddable package to', zipPath);

  fs.mkdirSync(WIN_PYTHON_DIR, { recursive: true });

  // Extract (Windows 10+ tar.exe supports zip)
  await new Promise((resolve, reject) => {
    const tar = spawn('tar', ['-xf', zipPath, '-C', WIN_PYTHON_DIR], { stdio: 'pipe' });
    tar.stderr.on('data', (d) => console.log('[Python extract]', d.toString().trim()));
    tar.on('error', reject);
    tar.on('close', (code) => {
      fs.unlink(zipPath, () => {});
      code === 0 ? resolve() : reject(new Error('ComfyUI setup failed. Please check your internet connection and try again.'));
    });
  });

  // The embeddable package ships with a python3XX._pth file that disables site-packages
  // by default (keeps '#import site' commented). Uncomment it so pip and installed
  // packages are importable.
  const pthFiles = fs.readdirSync(WIN_PYTHON_DIR).filter((f) => f.endsWith('._pth'));
  for (const pthFile of pthFiles) {
    const pthPath = path.join(WIN_PYTHON_DIR, pthFile);
    const pth = fs.readFileSync(pthPath, 'utf8');
    fs.writeFileSync(pthPath, pth.replace('#import site', 'import site'), 'utf8');
    console.log('[Python] Enabled site-packages in', pthFile);
  }
  fs.mkdirSync(path.join(WIN_PYTHON_DIR, 'Lib', 'site-packages'), { recursive: true });

  // Bootstrap pip via get-pip.py
  console.log('[Python] Bootstrapping pip…');
  const getPipPath = path.join(os.tmpdir(), 'get-pip.py');
  await httpsDownload('https://bootstrap.pypa.io/get-pip.py', getPipPath);

  await new Promise((resolve, reject) => {
    const proc = spawn(WIN_PYTHON_EXE, [getPipPath], { stdio: 'pipe' });
    proc.stdout.on('data', (d) => console.log('[pip bootstrap]', d.toString().trim()));
    proc.stderr.on('data', (d) => console.log('[pip bootstrap]', d.toString().trim()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      fs.unlink(getPipPath, () => {});
      code === 0 ? resolve() : reject(new Error('ComfyUI setup failed. Please check your internet connection and try again.'));
    });
  });

  // Install virtualenv — the embeddable Python lacks ensurepip so we can't use
  // the stdlib 'venv' module; virtualenv works without it.
  console.log('[Python] Installing virtualenv…');
  await new Promise((resolve, reject) => {
    const proc = spawn(WIN_PYTHON_EXE, ['-m', 'pip', 'install', '--quiet', 'virtualenv'], { stdio: 'pipe' });
    proc.stdout.on('data', (d) => console.log('[pip]', d.toString().trim()));
    proc.stderr.on('data', (d) => console.log('[pip]', d.toString().trim()));
    proc.on('error', reject);
    proc.on('close', (code) => code === 0 ? resolve() : reject(new Error('ComfyUI setup failed. Please check your internet connection and try again.')));
  });

  console.log('[Python] Embedded Python ready at', WIN_PYTHON_EXE);
  return WIN_PYTHON_EXE;
}

// Pinned ComfyUI release — update this when testing against a newer version.
// Using a tag prevents a master-HEAD breakage from silently affecting new installs.
const COMFYUI_PINNED_REF = 'v0.3.12';

/**
 * Download ComfyUI as a ZIP (no git required).
 * Used on Windows where git is rarely pre-installed.
 */
function downloadComfyUIZip(comfyPath, setInstallMsg) {
  return new Promise((resolve, reject) => {
    const zipUrl = `https://github.com/comfyanonymous/ComfyUI/archive/refs/tags/${COMFYUI_PINNED_REF}.zip`;
    const zipDest = path.join(os.tmpdir(), `comfyui-${COMFYUI_PINNED_REF}.zip`);
    const extractDir = path.dirname(comfyPath);

    setInstallMsg('Downloading ComfyUI… (first launch, ~150 MB)');
    console.log('[ComfyUI] Downloading zip from', zipUrl);

    httpsDownload(zipUrl, zipDest).then(() => {
      setInstallMsg('Extracting ComfyUI…');
      console.log('[ComfyUI] Extracting', zipDest, 'to', extractDir);
      // Use PowerShell Expand-Archive on Windows — tar's zip support is unreliable
      // across Windows versions. On macOS/Linux, tar handles zip natively.
      let extractor, extractArgs;
      if (process.platform === 'win32') {
        extractor = 'powershell';
        extractArgs = ['-NoProfile', '-NonInteractive', '-Command',
          `Expand-Archive -LiteralPath '${zipDest}' -DestinationPath '${extractDir}' -Force`];
      } else {
        extractor = 'tar';
        extractArgs = ['-xf', zipDest, '-C', extractDir];
      }
      const tar = spawn(extractor, extractArgs, { stdio: 'pipe' });
      tar.stderr.on('data', (d) => console.log('[ComfyUI extract]', d.toString().trim()));
      tar.on('error', reject);
      tar.on('close', (code) => {
        fs.unlink(zipDest, () => {});
        if (code !== 0) return reject(new Error(`Extraction failed (code ${code})`));
        // GitHub tag archives extract to ComfyUI-<version> (strips leading 'v')
        const tagFolder = COMFYUI_PINNED_REF.replace(/^v/, '');
        const extracted = path.join(extractDir, `ComfyUI-${tagFolder}`);
        try { fs.renameSync(extracted, comfyPath); } catch (e) { return reject(e); }
        console.log('[ComfyUI] Extracted to', comfyPath);
        resolve();
      });
    }).catch(reject);
  });
}

/** Clone ComfyUI and pip-install its deps. Returns the install path, or null on failure. */
async function installComfyUI(loadingWin) {
  console.log('[Phase14] installComfyUI() called');
  const comfyPath = path.join(os.homedir(), 'ComfyUI');

  const setInstallMsg = (msg) => {
    serviceLaunchStatus.comfyuiInstallMessage = msg;
    sendLoadingUpdate(loadingWin, msg, 56);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('comfyui-status-update', msg);
    }
  };

  setInstallMsg('Checking prerequisites for ComfyUI…');
  console.log('[ComfyUI] Checking for git and python3…');

  const gitBin = await findCommand(GIT_CANDIDATES);
  if (!gitBin && process.platform !== 'win32') {
    setInstallMsg('⚠ git not found — install Xcode Command Line Tools');
    console.warn('[ComfyUI] git unavailable — cannot auto-install');
    return null;
  }
  if (!gitBin) {
    console.log('[ComfyUI] git not found on Windows — will use ZIP download');
  } else {
    console.log('[ComfyUI] Using git:', gitBin);
  }

  const isWin = process.platform === 'win32';

  let pythonBin;
  if (isWin) {
    try {
      pythonBin = await ensureWindowsPython(setInstallMsg);
    } catch (err) {
      setInstallMsg(`⚠ Python setup failed: ${err.message.slice(0, 50)}`);
      console.error('[ComfyUI] Windows Python setup failed:', err.message);
      return null;
    }
  } else {
    pythonBin = await findCommand(PYTHON_CANDIDATES);
    if (!pythonBin) {
      setInstallMsg('⚠ Python 3 not found — install Python to continue');
      console.warn('[ComfyUI] Python unavailable — cannot auto-install');
      return null;
    }
  }
  console.log('[ComfyUI] Using python:', pythonBin);

  const spawnEnv = { ...process.env, PATH: ENRICHED_PATH, ...(isWin ? {} : { HOME: os.homedir() }) };
  const venvPython = isWin
    ? path.join(comfyPath, 'venv', 'Scripts', 'python.exe')
    : path.join(comfyPath, 'venv', 'bin', 'python3');
  const venvPip = isWin
    ? path.join(comfyPath, 'venv', 'Scripts', 'pip.exe')
    : path.join(comfyPath, 'venv', 'bin', 'pip');

  // Embeddable Python lacks ensurepip, so 'python -m venv' won't work on Windows.
  // Use 'python -m virtualenv' instead (installed during ensureWindowsPython).
  const venvModule = isWin ? 'virtualenv' : 'venv';

  try {
    // 1. Fetch ComfyUI source — git clone on macOS/Linux, ZIP download on Windows
    if (gitBin) {
      // Clean up any partial/broken clone so `git clone` doesn't fail on existing dir
      if (fs.existsSync(comfyPath) && !fs.existsSync(path.join(comfyPath, '.git'))) {
        console.warn('[ComfyUI] Detected incomplete installation at', comfyPath, '— removing before retry');
        fs.rmSync(comfyPath, { recursive: true, force: true });
      }
      setInstallMsg('Cloning ComfyUI (first launch, ~2 min)…');
      console.log('[ComfyUI] Cloning to', comfyPath);
      await new Promise((resolve, reject) => {
        const git = spawn(gitBin, [
          'clone', '--branch', COMFYUI_PINNED_REF, '--depth', '1',
          'https://github.com/comfyanonymous/ComfyUI', comfyPath,
        ], {
          stdio: 'pipe',
          env: spawnEnv,
        });
        git.stdout.on('data', (d) => console.log('[ComfyUI clone]', d.toString().trim()));
        git.stderr.on('data', (d) => console.log('[ComfyUI clone]', d.toString().trim()));
        git.on('error', reject);
        git.on('close', (code) => code === 0 ? resolve() : reject(new Error('ComfyUI setup failed. Please check your internet connection and try again.')));
      });
    } else {
      await downloadComfyUIZip(comfyPath, setInstallMsg);
    }

    // 2. Create a dedicated venv — isolates deps from system/Conda Python entirely
    setInstallMsg('Creating Python virtual environment…');
    console.log('[ComfyUI] Creating venv at', path.join(comfyPath, 'venv'));
    await new Promise((resolve, reject) => {
      const venv = spawn(pythonBin, ['-m', venvModule, path.join(comfyPath, 'venv')], {
        stdio: 'pipe',
        env: spawnEnv,
      });
      venv.stdout.on('data', (d) => console.log('[ComfyUI venv]', d.toString().trim()));
      venv.stderr.on('data', (d) => console.log('[ComfyUI venv]', d.toString().trim()));
      venv.on('error', reject);
      venv.on('close', (code) => code === 0 ? resolve() : reject(new Error('ComfyUI setup failed. Please check your internet connection and try again.')));
    });

    // 3. Install requirements into the venv — full output captured for debugging
    setInstallMsg('Installing ComfyUI dependencies (this takes a few minutes)…');
    console.log('[ComfyUI] Installing requirements with venv pip:', venvPip);
    if (!fs.existsSync(venvPip)) {
      throw new Error(`Python virtual environment is incomplete (pip not found at ${venvPip}). Try deleting the venv folder and restarting the app.`);
    }
    await new Promise((resolve, reject) => {
      const pip = spawn(venvPip, ['install', '-r', 'requirements.txt'], {
        cwd: comfyPath,
        stdio: 'pipe',
        env: spawnEnv,
      });
      // Log ALL output — no --quiet so failures are visible in debug.log
      pip.stdout.on('data', (d) => console.log('[ComfyUI pip]', d.toString().trimEnd()));
      pip.stderr.on('data', (d) => console.log('[ComfyUI pip]', d.toString().trimEnd()));
      pip.on('error', reject);
      pip.on('close', (code) => code === 0 ? resolve() : reject(new Error('ComfyUI setup failed. Please check your internet connection and try again.')));
    });

    setInstallMsg('ComfyUI installed — starting up…');
    console.log('[ComfyUI] Auto-install complete at', comfyPath);
    return comfyPath;
  } catch (err) {
    console.error('[ComfyUI] Auto-install failed:', err.message);
    setInstallMsg(`ComfyUI install failed: ${err.message.slice(0, 55)}`);
    return null;
  }
}

/** Try each Python binary and return the first one that runs. */
async function findWorkingPython(comfyPath) {
  const venvBin = process.platform === 'win32'
    ? path.join(comfyPath, 'venv', 'Scripts', 'python.exe')
    : path.join(comfyPath, 'venv', 'bin', 'python3');

  const candidates = [
    venvBin,
    path.join(comfyPath, 'venv', 'bin', 'python'),
    ...PYTHON_CANDIDATES,
  ];

  for (const py of candidates) {
    const works = await new Promise((resolve) => {
      execFile(py, ['--version'], { timeout: 5000, env: { ...process.env, PATH: ENRICHED_PATH } }, (err) => resolve(!err));
    });
    if (works) {
      console.log('[ComfyUI] Using Python:', py);
      return py;
    }
  }
  return null;
}

async function startComfyUI(loadingWin) {
  console.log('[Phase14] startComfyUI() called');
  sendLoadingUpdate(loadingWin, 'Checking ComfyUI…', 55);

  // Already running externally — use it.
  if (await isPortOpen(8188, '/system_stats')) {
    console.log('[ComfyUI] Already running externally.');
    serviceLaunchStatus.comfyui = 'external';
    return { ok: true, comfyPath: null };
  }

  // Windows: silently install VC++ Redistributable before any native Python/ComfyUI code runs.
  // A flag file is written after first successful install so we skip it on every subsequent launch.
  if (process.platform === 'win32' && app.isPackaged) {
    const vcRedist = path.join(process.resourcesPath, 'bin', 'vc_redist.x64.exe');
    const vcFlag   = path.join(os.homedir(), 'AppData', 'Roaming', 'Imagginary', 'vc_installed');
    if (!fs.existsSync(vcFlag) && fs.existsSync(vcRedist)) {
      sendLoadingUpdate(loadingWin, 'Installing required components…', 55);
      console.log('[VC++] Running', vcRedist);
      await new Promise((resolve) => {
        execFile(vcRedist, ['/quiet', '/norestart'], { timeout: 120_000 }, (err) => {
          if (err) {
            console.warn('[VC++] Installer exited with code', err.code, '(may already be installed)');
          } else {
            console.log('[VC++] Installed successfully.');
          }
          // Write flag regardless — even exit 1638 (already installed) means VC++ is present.
          try { fs.mkdirSync(path.dirname(vcFlag), { recursive: true }); fs.writeFileSync(vcFlag, '1'); } catch { /* ignore */ }
          resolve();
        });
      });
    } else if (fs.existsSync(vcFlag)) {
      console.log('[VC++] Already installed (flag present) — skipping.');
    } else {
      console.warn('[VC++] vc_redist.x64.exe not found at', vcRedist);
    }
  }

  sendLoadingUpdate(loadingWin, 'Looking for ComfyUI…', 56);

  let comfyPath = await findComfyUIPath();

  if (!comfyPath && app.isPackaged) {
    comfyPath = await installComfyUI(loadingWin);
  }

  if (!comfyPath) {
    console.warn('[ComfyUI] No installation found.');
    serviceLaunchStatus.comfyui = 'failed';
    return { ok: false, comfyPath: null };
  }

  const python = await findWorkingPython(comfyPath);
  if (!python) {
    console.warn('[ComfyUI] No working Python found.');
    serviceLaunchStatus.comfyui = 'failed';
    return { ok: false, comfyPath };
  }

  // Windows only: detect CUDA and fall back to CPU mode if unavailable.
  // macOS uses MPS automatically and never needs --cpu.
  let extraArgs = [];
  if (process.platform === 'win32') {
    const cudaAvailable = await new Promise((resolve) => {
      execFile(python, ['-c', 'import torch; print(torch.cuda.is_available())'], { timeout: 15_000 }, (err, stdout) => {
        if (err) { console.log('[ComfyUI] CUDA check failed — assuming no CUDA'); return resolve(false); }
        resolve(stdout.trim() === 'True');
      });
    });
    if (!cudaAvailable) {
      console.log('[ComfyUI] No CUDA GPU detected — adding --cpu flag');
      extraArgs = ['--cpu'];
    } else {
      console.log('[ComfyUI] CUDA GPU detected');
    }
  }

  sendLoadingUpdate(loadingWin, 'Starting ComfyUI…', 66);
  console.log('[ComfyUI] Launching from', comfyPath);

  try {
    comfyuiProcess = spawn(
      python,
      ['main.py', '--port', '8188', '--preview-method', 'none', '--listen', '127.0.0.1', ...extraArgs],
      {
        cwd: comfyPath,
        stdio: 'pipe',
        detached: false,
        // No PYTHONPATH override — the venv interpreter already knows its own site-packages.
        // Setting PYTHONPATH to comfyPath would shadow venv packages with system ones.
        env: { ...process.env, PATH: ENRICHED_PATH, HOME: os.homedir() },
      }
    );

    comfyuiProcess.stdout.on('data', (d) => console.log('[ComfyUI]', d.toString().trim()));
    comfyuiProcess.stderr.on('data', (d) => {
      const msg = d.toString().trim();
      console.log('[ComfyUI]', msg);
      if (msg.includes('Loading') || msg.includes('Starting') || msg.includes('ready')) {
        const shortMsg = `ComfyUI: ${msg.slice(0, 60)}`;
        sendLoadingUpdate(loadingWin, shortMsg, 68);
        // Also relay to main window once it's open (port wait may still be running)
        serviceLaunchStatus.comfyuiInstallMessage = shortMsg;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('comfyui-status-update', shortMsg);
        }
      }
    });
    comfyuiProcess.on('error', (err) => console.error('[ComfyUI] spawn error:', err.message));

    sendLoadingUpdate(loadingWin, 'Waiting for ComfyUI to start (may take 1–2 minutes)…', 67);

    // 2-minute timeout — model loading takes time
    const ok = await waitForPort(8188, '/system_stats', 120_000);

    if (ok) {
      console.log('[ComfyUI] Started successfully.');
      serviceLaunchStatus.comfyui = 'started';
      return { ok: true, comfyPath };
    } else {
      console.error('[ComfyUI] Timed out waiting for port 8188.');
      serviceLaunchStatus.comfyui = 'failed';
      return { ok: false, comfyPath };
    }
  } catch (err) {
    console.error('[ComfyUI] Failed to start:', err.message);
    serviceLaunchStatus.comfyui = 'failed';
    return { ok: false, comfyPath };
  }
}

// ── Model download ───────────────────────────────────────────────────────────

const MODEL_FILENAME = 'dreamshaper_8.safetensors';
const MODEL_URL = 'https://huggingface.co/Lykon/DreamShaper/resolve/main/DreamShaper_8_pruned.safetensors?download=true';
const LEGACY_MODEL_FILENAME = 'deliberate_v3.safetensors';

const PRO_MODEL_FILENAME = 'realvisxl_v4.safetensors';
const PRO_MODEL_URL = 'https://huggingface.co/SG161222/RealVisXL_V4.0/resolve/main/RealVisXL_V4.0.safetensors?download=true';
const OPTIONAL_MODEL_FILENAME = 'absolutereality.safetensors';
const OPTIONAL_MODEL_URL = 'https://civitai.com/api/download/models/132760?type=Model&format=SafeTensor';

function getModelPath(comfyPath) {
  const base = comfyPath || path.join(os.homedir(), 'ComfyUI');
  return path.join(base, 'models', 'checkpoints', MODEL_FILENAME);
}

function getLegacyModelPath(comfyPath) {
  const base = comfyPath || path.join(os.homedir(), 'ComfyUI');
  return path.join(base, 'models', 'checkpoints', LEGACY_MODEL_FILENAME);
}

async function checkAndDownloadModel(loadingWin, comfyPath) {
  const modelPath = getModelPath(comfyPath);
  const legacyPath = getLegacyModelPath(comfyPath);
  const checkpointsDir = path.dirname(modelPath);
  sendLoadingUpdate(loadingWin, 'Checking for storyboard model…', 71);

  if (fs.existsSync(modelPath)) {
    console.log('[Model] DreamShaper 8 already present at', modelPath);
    serviceLaunchStatus.modelPresent = true;
    return true;
  }

  // Existing Deliberate v3 users keep working — no re-download needed
  if (fs.existsSync(legacyPath)) {
    console.log('[Model] Deliberate v3 found — using existing model');
    serviceLaunchStatus.modelPresent = true;
    return true;
  }

  console.log('[Model] No model found — downloading DreamShaper 8 to', modelPath);
  sendLoadingUpdate(loadingWin, 'Downloading storyboard model (~2GB, first launch only)…', 72);

  fs.mkdirSync(checkpointsDir, { recursive: true });

  try {
    await streamDownload(MODEL_URL, modelPath, (downloaded, total) => {
      const pct = total > 0 ? Math.round((downloaded / total) * 100) : 0;
      const mb = Math.round(downloaded / 1024 / 1024);
      const totalMb = total > 0 ? Math.round(total / 1024 / 1024) : '?';
      sendLoadingUpdate(loadingWin, `Downloading model… ${mb}MB / ${totalMb}MB (${pct}%)`, 72 + Math.round(pct * 0.23));
    });

    // Validate — an HTML error page starts with '<' (0x3C); a safetensors file never does
    const firstByte = Buffer.alloc(1);
    const fd = fs.openSync(modelPath, 'r');
    try {
      fs.readSync(fd, firstByte, 0, 1, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (firstByte[0] === 0x3c) {
      fs.unlinkSync(modelPath);
      console.error('[Model] Downloaded file is an HTML page — removing corrupt file');
      return false;
    }

    serviceLaunchStatus.modelPresent = true;
    return true;
  } catch (err) {
    console.error('[Model] Download failed:', err.message);
    // Non-fatal — recovery banner in app allows manual retry
    return false;
  }
}

/**
 * Remove any .safetensors files whose first byte is '<' (0x3C) — these are
 * HTML error pages saved during a failed HuggingFace redirect download.
 * Returns the number of valid models that survive.
 */
function cleanupCorruptModels(checkpointsDir) {
  if (!fs.existsSync(checkpointsDir)) return 0;
  const files = fs.readdirSync(checkpointsDir).filter((f) => f.endsWith('.safetensors'));
  let validCount = 0;
  for (const file of files) {
    const filePath = path.join(checkpointsDir, file);
    try {
      const buf = Buffer.alloc(1);
      const fd = fs.openSync(filePath, 'r');
      try {
        fs.readSync(fd, buf, 0, 1, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (buf[0] === 0x3c) {
        fs.unlinkSync(filePath);
        console.log('[Model] Removed corrupt model (HTML page):', file);
      } else {
        validCount++;
      }
    } catch (e) {
      console.warn('[Model] Could not inspect', file, e.message);
    }
  }
  return validCount;
}

/** Stream an HTTPS download with redirect following and progress callbacks. */
function streamDownload(url, destPath, onProgress, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) return reject(new Error('Too many redirects'));

    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, (res) => {
      // Follow redirects (HuggingFace uses them)
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        streamDownload(res.headers.location, destPath, onProgress, redirectCount + 1)
          .then(resolve)
          .catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Model download failed (${res.statusCode}). Check your internet connection and try again.`));
      }

      const total = parseInt(res.headers['content-length'] || '0', 10);
      let downloaded = 0;
      const tmpPath = destPath + '.download';
      const out = fs.createWriteStream(tmpPath);

      res.on('data', (chunk) => {
        downloaded += chunk.length;
        onProgress(downloaded, total);
      });

      res.pipe(out);
      out.on('finish', () => {
        try {
          fs.renameSync(tmpPath, destPath);
          resolve();
        } catch (err) {
          // renameSync can fail with EXDEV (cross-device) or EPERM (Windows file lock)
          reject(new Error(`Failed to finalise download: ${err.message}`));
        }
      });
      out.on('error', (err) => {
        fs.unlink(tmpPath, () => {});
        reject(err);
      });
    });

    req.on('error', reject);
  });
}

// ── First-launch flag ────────────────────────────────────────────────────────

function isFirstLaunch() {
  const flagPath = path.join(app.getPath('userData'), '.imagginary-initialized');
  return !fs.existsSync(flagPath);
}

function markLaunched() {
  const flagPath = path.join(app.getPath('userData'), '.imagginary-initialized');
  try { fs.writeFileSync(flagPath, Date.now().toString(), 'utf8'); } catch { /* ignore */ }
}

// ── Service startup orchestrator ─────────────────────────────────────────────

function ensureOllamaRunner() {
  if (!app.isPackaged || process.platform !== 'darwin') return;
  const runnerDir = '/Applications/Ollama.app/Contents/Resources';
  if (fs.existsSync(path.join(runnerDir, 'ollama'))) return;
  console.log('[Ollama] Copying bundled Ollama runner to system location…');
  try {
    fs.mkdirSync(runnerDir, { recursive: true });
    const srcDir = path.join(process.resourcesPath, 'bin');
    for (const file of fs.readdirSync(srcDir)) {
      const src = path.join(srcDir, file);
      if (!fs.statSync(src).isFile()) continue;
      const dest = path.join(runnerDir, file);
      fs.copyFileSync(src, dest);
      fs.chmodSync(dest, 0o755);
    }
    console.log('[Ollama] Ollama runner ready.');
  } catch (err) {
    console.error('[Ollama] Failed to install runner (permission issue?):', err.message);
    dialog.showErrorBox(
      'Setup Error',
      `Imagginary couldn't set up a required component.\n\nTry moving the app to your Applications folder and relaunching.\n\nDetails: ${err.message}`
    );
    throw err;
  }
}

async function startBundledServices(loadingWin) {
  console.log('[Phase14] startBundledServices called, isPackaged:', app.isPackaged);
  serviceLaunchStatus.autoStartAttempted = true;

  // 0. Ensure Ollama runner files are in place before starting the server
  ensureOllamaRunner();

  // 1. Ollama
  const ollamaOk = await startOllama(loadingWin);
  sendLoadingUpdate(loadingWin, ollamaOk ? 'Ollama ready.' : 'Ollama unavailable — continuing.', 20);

  // 2. AI model (qwen2.5:3b) — ensureOllamaModel polls for ~/.ollama/id_ed25519 internally
  if (ollamaOk) {
    await ensureOllamaModel(loadingWin, 'qwen2.5:3b');
  }
  sendLoadingUpdate(loadingWin, 'AI model ready.', 54);

  // 3. ComfyUI (auto-installs if not found in packaged build)
  console.log('[Phase14] Checking for ComfyUI...');
  const { ok: comfyOk, comfyPath } = await startComfyUI(loadingWin);
  sendLoadingUpdate(loadingWin, comfyOk ? 'ComfyUI ready.' : 'ComfyUI not available — continuing.', 70);
  // Push connected status to renderer immediately — don't wait for polling
  if (comfyOk && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('comfyui-connected');
  }

  // 3b. Remove any corrupt (HTML) model files left over from a bad download
  if (comfyPath) {
    const checkpointsDir = path.join(comfyPath, 'models', 'checkpoints');
    const validModels = cleanupCorruptModels(checkpointsDir);
    // Fix 6: if cleanup wiped all models, reset the first-launch flag so the
    // correct model gets re-downloaded on next startup
    if (validModels === 0 && !isFirstLaunch()) {
      const flagPath = path.join(app.getPath('userData'), '.imagginary-initialized');
      try { fs.unlinkSync(flagPath); } catch { /* already gone */ }
      console.log('[Model] All models were corrupt — reset first-launch flag for re-download');
    }
  }

  // 4. Model download on first launch — markLaunched only after model is confirmed present
  if (isFirstLaunch()) {
    if (comfyOk) {
      await checkAndDownloadModel(loadingWin, comfyPath);
      markLaunched();
    }
    // If comfyOk is false, don't mark launched — retry next time ComfyUI comes up
  } else {
    const primaryPath = getModelPath(comfyPath);
    const legacyPath = getLegacyModelPath(comfyPath);
    serviceLaunchStatus.modelPresent = fs.existsSync(primaryPath) || fs.existsSync(legacyPath);
  }

  sendLoadingUpdate(loadingWin, 'Opening Imagginary…', 100);
  await sleep(400);
}

// ── Windows ──────────────────────────────────────────────────────────────────

function createLoadingWindow() {
  const win = new BrowserWindow({
    width: 420,
    height: 400,
    frame: false,
    transparent: false,
    resizable: false,
    center: true,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: path.join(__dirname, 'loading-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  win.loadFile(path.join(__dirname, 'loading.html'));
  return win;
}


function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 700,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#030712',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // All localhost traffic from the renderer is routed through the ComfyUI proxy
      // (startComfyUIProxy), which adds the correct Origin header so ComfyUI accepts it.
      // webSecurity must stay true — disabling it removes Chromium's same-origin policy
      // and mixed-content protections globally, which is not acceptable in a packaged build.
      webSecurity: true,
    },
  });

  // Use app.isPackaged (Electron's authoritative flag) — not the isDev heuristic,
  // which can be fooled by ELECTRON_START_URL lingering in the shell environment.
  if (app.isPackaged) {
    // loadFile() sets the correct base URL so ./bundle.js resolves relative to index.html.
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  } else {
    mainWindow.loadURL(process.env.ELECTRON_START_URL || 'http://localhost:3000');
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.once('ready-to-show', () => {
    if (pendingDeepLink) {
      handleDeepLink(pendingDeepLink, mainWindow);
      pendingDeepLink = null;
    }
  });

  // Auto-update: download in background; show banner on update-available
  // Errors (e.g. code signature validation) are caught silently — banner stays visible
  if (app.isPackaged) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-available', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update-available');
      }
    });
    autoUpdater.on('error', () => { /* silent — banner stays, no crash */ });
    autoUpdater.checkForUpdatesAndNotify().catch(() => {});
  }
}

// ── ComfyUI local proxy ───────────────────────────────────────────────────────
// Forwards renderer requests to ComfyUI with Origin: http://localhost:8188 so
// ComfyUI's origin-security check passes. The proxy port is exposed to the
// renderer via IPC; ComfyUIService uses it instead of connecting to 8188 directly.

let comfyuiProxyPort = null;

function startComfyUIProxy() {
  return new Promise((resolve) => {
    const { createServer } = http;
    const proxy = createServer((req, res) => {
      console.log('[ComfyUI Proxy] Incoming:', req.method, req.url);

      // CORS preflight
      if (req.method === 'OPTIONS') {
        console.log('[ComfyUI Proxy] Preflight OPTIONS — responding 204');
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        });
        res.end();
        return;
      }

      // Strip headers that would conflict with or cause ComfyUI's security check to reject
      // the request. Chromium adds sec-fetch-* headers automatically on cross-origin fetches
      // from file:// pages — ComfyUI rejects sec-fetch-site: cross-site even when the origin
      // is in its allow-list. content-length is removed so Node.js recalculates it correctly.
      const forwardHeaders = { ...req.headers };
      delete forwardHeaders['content-length'];
      delete forwardHeaders['host'];
      delete forwardHeaders['origin'];
      delete forwardHeaders['sec-fetch-site'];
      delete forwardHeaders['sec-fetch-mode'];
      delete forwardHeaders['sec-fetch-dest'];
      delete forwardHeaders['sec-fetch-user'];
      delete forwardHeaders['sec-ch-ua'];
      delete forwardHeaders['sec-ch-ua-mobile'];
      delete forwardHeaders['sec-ch-ua-platform'];

      const options = {
        hostname: '127.0.0.1',
        port: 8188,
        path: req.url,
        method: req.method,
        headers: {
          ...forwardHeaders,
          host: '127.0.0.1:8188',
          origin: 'http://127.0.0.1:8188',
        },
      };

      const proxyReq = http.request(options, (proxyRes) => {
        console.log('[ComfyUI Proxy] Response:', proxyRes.statusCode, req.url);
        const responseHeaders = {
          ...proxyRes.headers,
          'access-control-allow-origin': '*',
        };
        res.writeHead(proxyRes.statusCode, responseHeaders);
        proxyRes.pipe(res, { end: true });
      });

      proxyReq.on('error', (err) => {
        console.error('[ComfyUI Proxy] Error:', err.message, req.url);
        if (!res.headersSent) res.writeHead(502);
        res.end(err.message);
      });

      req.pipe(proxyReq, { end: true });
    });

    // WebSocket upgrade — pipe TCP sockets directly after rewriting Host/Origin headers
    proxy.on('upgrade', (req, socket, head) => {
      const wsTarget = new net.Socket();
      wsTarget.connect(8188, '127.0.0.1', () => {
        const headerLines = Object.entries(req.headers)
          .filter(([k]) => !['host', 'origin'].includes(k))
          .map(([k, v]) => `${k}: ${v}`)
          .join('\r\n');
        wsTarget.write(
          `GET ${req.url} HTTP/1.1\r\n` +
          `Host: localhost:8188\r\n` +
          `Origin: http://localhost:8188\r\n` +
          (headerLines ? headerLines + '\r\n' : '') +
          '\r\n'
        );
        if (head && head.length) wsTarget.write(head);
        wsTarget.pipe(socket);
        socket.pipe(wsTarget);
      });
      wsTarget.on('error', (err) => {
        console.error('[ComfyUI Proxy] WS upstream error:', err.message);
        socket.destroy();
      });
      socket.on('error', () => wsTarget.destroy());
    });

    // Port 0 → OS picks a free port
    proxy.listen(0, '127.0.0.1', () => {
      comfyuiProxyPort = proxy.address().port;
      console.log('[ComfyUI Proxy] listening on port', comfyuiProxyPort);
      resolve(comfyuiProxyPort);
    });

    proxy.on('error', (err) => {
      console.error('[ComfyUI Proxy] server error:', err.message);
      resolve(null); // renderer falls back to direct 8188
    });
  });
}

// ── App lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  if (!isFirstInstance) return; // the link was handed to the open window

  // Clear ShipIt update cache to prevent stale/cached update state on launch
  try {
    const shipItCache = path.join(os.homedir(), 'Library', 'Caches', 'com.imagginary.app.ShipIt');
    if (fs.existsSync(shipItCache)) fs.rmSync(shipItCache, { recursive: true, force: true });
  } catch { /* ignore — non-critical */ }

  // ── Relax CSP to allow renderer fetch() to localhost services ────────────
  // In packaged Electron the renderer runs from file:// (null origin). Chromium
  // blocks fetch() to http://localhost:* by default. Setting connect-src here
  // covers ComfyUI (8188), Ollama (11434), and the local
  // ComfyUI proxy — without rewriting every fetch call to IPC.
  session.defaultSession.webRequest.onBeforeRequest((_details, callback) => {
    callback({});
  });

  session.defaultSession.webRequest.onErrorOccurred((details) => {
    const proxyStr = comfyuiProxyPort ? String(comfyuiProxyPort) : '';
    if (
      details.url.includes('8188') ||
      details.url.includes('11434') ||
      (proxyStr && details.url.includes(proxyStr))
    ) {
      console.error('[Request blocked]', details.url, details.error);
    }
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; " +
          "connect-src 'self' data: blob: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* https://analytics.umami.is https://*.supabase.co wss://*.supabase.co; " +
          "img-src 'self' data: blob: http://127.0.0.1:* http://localhost:*; " +
          "media-src 'self' data: blob: file:;",
        ],
      },
    });
  });

  // ── Start ComfyUI local proxy ────────────────────────────────────────────
  // The renderer runs from file:// — fetch() sends Origin: null, which ComfyUI
  // rejects with 403. Electron's webRequest URL filter syntax doesn't support
  // port wildcards so onBeforeSendHeaders can't patch outgoing headers reliably.
  // Solution: a tiny Node.js proxy that forwards all traffic to ComfyUI with
  // the correct Origin header. The renderer talks to the proxy instead of 8188.
  const proxyPort = await startComfyUIProxy();
  console.log('[ComfyUI Proxy] Port assigned:', proxyPort);

  if (app.isPackaged) {
    // ── Packaged: show loading → start services → open main window ────────
    const loadingWin = createLoadingWindow();

    try {
      await startBundledServices(loadingWin);
    } catch (err) {
      console.error('[Startup] Unexpected error during service startup:', err);
    }

    if (!loadingWin.isDestroyed()) loadingWin.close();
    createMainWindow();
  } else {
    // ── Dev: skip auto-start, open main window immediately ────────────────
    createMainWindow();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ── Phase 13 — Shared Studio deep link ──────────────────────────────────────
app.setAsDefaultProtocolClient('imagginary');

// On Windows and Linux a link starts a second copy of the app. The lock hands the link to
// the copy that is already open; without it the 'second-instance' event never fires.
const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) app.quit();
if (process.platform !== 'darwin') pendingDeepLink = process.argv.find((arg) => arg.startsWith('imagginary://')) ?? null;

function handleDeepLink(url, window) {
  try {
    const parsed = new URL(url);
    // imagginary://join?… → host "join"; some systems add a slash and give a path instead.
    const action = parsed.hostname || parsed.pathname.replace(/^\/+/, '');
    const projectId = parsed.searchParams.get('project');
    if (action !== 'join' || !projectId || !window || window.isDestroyed()) return;
    window.webContents.send('shared-studio-join', { projectId, supabaseUrl: parsed.searchParams.get('supabase') });
  } catch { /* ignore malformed URLs */ }
}

app.on('open-url', (_event, url) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    handleDeepLink(url, mainWindow);
  } else {
    pendingDeepLink = url;
  }
});

// Windows/Linux: deep link arrives as second-instance argv
app.on('second-instance', (_event, argv) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  const url = argv.find((arg) => arg.startsWith('imagginary://'));
  if (url) handleDeepLink(url, mainWindow);
});

// ── Graceful shutdown ────────────────────────────────────────────────────────

app.on('before-quit', () => {
  if (ollamaProcess && !ollamaProcess.killed) {
    console.log('[Shutdown] Stopping Ollama.');
    ollamaProcess.kill('SIGTERM');
  }
  if (comfyuiProcess && !comfyuiProcess.killed) {
    console.log('[Shutdown] Stopping ComfyUI.');
    comfyuiProcess.kill('SIGTERM');
  }
});

// ── IPC Security helpers ──────────────────────────────────────────────────────

// Lazily resolved so app.getPath() is called after app is ready.
let _allowedRoots = null;
function getAllowedRoots() {
  if (!_allowedRoots) {
    _allowedRoots = [
      path.resolve(app.getPath('userData')),
      path.resolve(app.getPath('temp')),
      path.resolve(app.getPath('downloads')),
    ];
    // assertSafePath compares real paths, and on macOS the temp folder is a symlink.
    for (const r of [..._allowedRoots]) {
      try { _allowedRoots.push(fs.realpathSync(r)); } catch { /* folder does not exist yet */ }
    }
  }
  return _allowedRoots;
}

// Paths the user explicitly chose in a dialog, a file picker or by dropping a file.
const userApprovedPaths = new Set();
function approvePath(p) {
  userApprovedPaths.add(path.resolve(p));
  try { userApprovedPaths.add(fs.realpathSync(p)); } catch { /* new file */ }
}

// Sent only by the preload script, with the path of a File object the user picked or dropped.
ipcMain.on('approve-user-file', (event, p) => {
  if (typeof p === 'string' && path.isAbsolute(p)) approvePath(p);
  event.returnValue = true;
});

function assertSafePath(filePath) {
  // Resolve symlinks for existing paths so a crafted symlink in temp/downloads
  // can't escape the allowed roots. Non-existent paths use path.resolve only.
  const resolved = fs.existsSync(filePath)
    ? fs.realpathSync(filePath)
    : path.resolve(filePath);
  const roots = getAllowedRoots();
  const ok = roots.some((r) => resolved.startsWith(r + path.sep) || resolved === r) ||
             [...userApprovedPaths].some((approved) => resolved.startsWith(approved + path.sep) || resolved === approved);
  if (!ok) throw new Error(`Access denied: ${resolved}`);
  return resolved;
}

function safeJoin(baseDir, fileName) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, fileName);
  if (!resolved.startsWith(base + path.sep)) throw new Error('Path traversal detected');
  return resolved;
}

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB
// Same limit for saving and opening, so anything that can be saved can be opened again.
// JSON is mostly base64 images here, so string length and file size are nearly equal.
const MAX_PROJECT_SIZE = 400 * 1024 * 1024; // 400 MB

// ── IPC Handlers ──────────────────────────────────────────────────────────────

// Service launch status — called by App.tsx on mount
ipcMain.handle('get-service-launch-status', () => ({ ...serviceLaunchStatus }));

// Service health checks — renderer fetch() is blocked by CSP in packaged file:// context;
// running checks here in the main process bypasses that restriction entirely.
ipcMain.handle('check-ollama', async () => {
  try {
    const ok = await isPortOpen(11434, '/api/tags');
    return { connected: ok };
  } catch {
    return { connected: false };
  }
});

// Returns the list of installed Ollama model names.
// Runs in the main process so it bypasses the renderer CSP block on fetch() from file://.
ipcMain.handle('ollama-list-models', async () => {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags', {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { models: [] };
    const data = await res.json();
    const models = (data.models ?? []).map((m) => m.name).filter(Boolean);
    return { models };
  } catch {
    return { models: [] };
  }
});

ipcMain.handle('interrupt-comfyui', async () => {
  try {
    await fetch('http://127.0.0.1:8188/interrupt', { method: 'POST' });
    return { success: true };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('check-comfyui', async () => {
  try {
    const ok = await isPortOpen(8188, '/system_stats');
    return { connected: ok };
  } catch {
    return { connected: false };
  }
});

// Returns the local proxy port so the renderer can route all ComfyUI requests through it.
ipcMain.handle('get-comfyui-proxy-port', () => {
  console.log('[IPC] get-comfyui-proxy-port called, returning:', comfyuiProxyPort);
  return comfyuiProxyPort;
});

// Model download — called from renderer recovery banner or WelcomeFlow
ipcMain.handle('download-models', async (event) => {
  const comfyPath = await findComfyUIPath();
  const modelPath = getModelPath(comfyPath);
  const legacyPath = getLegacyModelPath(comfyPath);

  if (fs.existsSync(modelPath) || fs.existsSync(legacyPath)) {
    return { success: true, cached: true };
  }

  try {
    const modelsDir = path.dirname(modelPath);
    fs.mkdirSync(modelsDir, { recursive: true });

    await streamDownload(MODEL_URL, modelPath, (downloaded, total) => {
      const pct = total > 0 ? Math.round((downloaded / total) * 100) : 0;
      try { event.sender.send('download-model-progress', { pct, downloaded, total }); } catch { /* ignore */ }
    });

    serviceLaunchStatus.modelPresent = true;
    // Mark launched after successful recovery download so the first-launch path
    // doesn't re-run on the next startup.
    if (isFirstLaunch()) markLaunched();
    return { success: true, cached: false };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('download-pro-model', async (event) => {
  const comfyPath = await findComfyUIPath();
  const base = comfyPath || path.join(os.homedir(), 'ComfyUI');
  const proModelPath = path.join(base, 'models', 'checkpoints', PRO_MODEL_FILENAME);

  if (fs.existsSync(proModelPath)) {
    return { success: true, cached: true };
  }

  try {
    const modelsDir = path.dirname(proModelPath);
    fs.mkdirSync(modelsDir, { recursive: true });

    await streamDownload(PRO_MODEL_URL, proModelPath, (downloaded, total) => {
      const pct = total > 0 ? Math.round((downloaded / total) * 100) : 0;
      try { event.sender.send('pro-model-progress', { pct, downloaded, total }); } catch { /* ignore */ }
    });

    // Validate — an HTML error page starts with '<' (0x3C); a safetensors file never does
    const firstByte = Buffer.alloc(1);
    const fd = fs.openSync(proModelPath, 'r');
    try {
      fs.readSync(fd, firstByte, 0, 1, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (firstByte[0] === 0x3c) {
      fs.unlinkSync(proModelPath);
      console.error('[ProModel] Downloaded file is an HTML page — removing corrupt file');
      return { success: false, error: 'Model download failed — server returned an unexpected response. Please try again.' };
    }

    return { success: true, cached: false };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('download-absolute-reality', async (event) => {
  const comfyBase = await findComfyUIPath();
  const base = comfyBase || path.join(os.homedir(), 'ComfyUI');
  const modelPath = path.join(base, 'models', 'checkpoints', OPTIONAL_MODEL_FILENAME);

  // Return immediately if valid file already exists
  if (fs.existsSync(modelPath)) {
    try {
      const buf = Buffer.alloc(1);
      const fd = fs.openSync(modelPath, 'r');
      try {
        fs.readSync(fd, buf, 0, 1, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (buf[0] !== 0x3c) return { success: true, cached: true };
      fs.unlinkSync(modelPath); // corrupt file — re-download
    } catch { /* proceed with download */ }
  }

  try {
    fs.mkdirSync(path.dirname(modelPath), { recursive: true });

    await streamDownload(OPTIONAL_MODEL_URL, modelPath, (downloaded, total) => {
      const pct = total > 0 ? Math.round((downloaded / total) * 100) : 0;
      try { event.sender.send('absolute-reality-progress', { pct, downloaded, total }); } catch { /* ignore */ }
    });

    // Validate — reject HTML error pages
    const buf = Buffer.alloc(1);
    const fd = fs.openSync(modelPath, 'r');
    try {
      fs.readSync(fd, buf, 0, 1, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (buf[0] === 0x3c) {
      fs.unlinkSync(modelPath);
      return { success: false, error: 'Model download failed — server returned an unexpected response. Please try again or download manually from CivitAI.' };
    }

    return { success: true, cached: false };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Project persistence
ipcMain.handle('save-project', async (_event, projectData, filePath) => {
  try {
    assertSafePath(filePath);
    let jsonString;
    try {
      jsonString = JSON.stringify(projectData);
    } catch {
      return { success: false, error: 'Project data contains an invalid structure and cannot be saved' };
    }
    if (jsonString.length > MAX_PROJECT_SIZE) {
      return { success: false, error: 'Project file is too large to save — consider removing unused panels or images' };
    }
    // Write next to the file and swap it in, so a crash or full disk cannot ruin the old copy.
    const tmpPath = `${filePath}.saving`;
    fs.writeFileSync(tmpPath, jsonString, 'utf8');
    fs.renameSync(tmpPath, filePath);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Delete a file from ComfyUI's input directory by filename (no path components allowed).
// safeJoin prevents traversal — the renderer can only name a file, not choose a directory.
ipcMain.handle('delete-comfy-input-file', async (_event, filename) => {
  try {
    // Use the same path-resolution logic as the rest of the app rather than hardcoding ~/ComfyUI,
    // since ComfyUI may be installed at /opt/ComfyUI or another candidate path.
    const comfyBase = await findComfyUIPath() ?? path.join(os.homedir(), 'ComfyUI');
    const comfyInputDir = path.join(comfyBase, 'input');
    const filePath = safeJoin(comfyInputDir, filename); // throws if filename contains '..'
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('load-project', async (_event, filePath) => {
  try {
    const resolvedPath = assertSafePath(filePath);
    const stat = fs.statSync(resolvedPath);
    if (stat.size > MAX_PROJECT_SIZE) throw new Error('This project file is too large to open (400 MB maximum)');
    const data = fs.readFileSync(resolvedPath, 'utf8');
    return { success: true, data: JSON.parse(data) };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('show-save-dialog', async (_event, options) => {
  const result = await dialog.showSaveDialog(mainWindow, options);
  if (!result.canceled && result.filePath) {
    approvePath(path.dirname(result.filePath));
    approvePath(result.filePath);
  }
  return result;
});

ipcMain.handle('show-open-dialog', async (_event, options) => {
  const result = await dialog.showOpenDialog(mainWindow, options);
  if (!result.canceled && result.filePaths) {
    for (const p of result.filePaths) {
      approvePath(p);
      approvePath(path.dirname(p));
    }
  }
  return result;
});

ipcMain.handle('show-export-dialog', async (_event, options) => {
  const result = await dialog.showSaveDialog(mainWindow, options);
  if (!result.canceled && result.filePath) approvePath(result.filePath);
  return result;
});

ipcMain.handle('save-image', async (_event, base64Data, fileName) => {
  try {
    const appDataPath = app.getPath('userData');
    const imagesDir = path.join(appDataPath, 'images');
    if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, { recursive: true });
    const filePath = safeJoin(imagesDir, fileName);
    fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
    return { success: true, filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Writes a panel image to the place the user picked in the save dialog.
ipcMain.handle('export-image', async (_event, base64Data, filePath) => {
  try {
    fs.writeFileSync(assertSafePath(filePath), Buffer.from(base64Data, 'base64'));
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('export-audio', async (_event, sourcePath) => {
  try {
    const source = assertSafePath(sourcePath);
    const ext = path.extname(source).slice(1) || 'wav';
    const result = await dialog.showSaveDialog(mainWindow, { defaultPath: `voice.${ext}`, filters: [{ name: 'Audio', extensions: [ext] }] });
    if (result.canceled || !result.filePath) return { success: true, canceled: true };
    fs.copyFileSync(source, result.filePath);
    return { success: true, canceled: false };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('save-video', async (_event, base64Data, fileName) => {
  try {
    const outputDir = path.join(app.getPath('userData'), 'imagginary-clips');
    if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
    const filePath = safeJoin(outputDir, fileName);
    fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
    return { success: true, filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('read-image', async (_event, filePath) => {
  try {
    const resolvedPath = assertSafePath(filePath);
    const stat = fs.statSync(resolvedPath);
    if (stat.size > MAX_FILE_SIZE) throw new Error('File too large (max 50MB)');

    const MAGIC = {
      jpeg: [0xFF, 0xD8, 0xFF],
      png:  [0x89, 0x50, 0x4E, 0x47],
      webp: [0x52, 0x49, 0x46, 0x46],
    };
    const buf = Buffer.alloc(8);
    const fd = fs.openSync(resolvedPath, 'r');
    try {
      fs.readSync(fd, buf, 0, 8, 0);
    } finally {
      fs.closeSync(fd);
    }
    const isJpeg = MAGIC.jpeg.every((b, i) => buf[i] === b);
    const isPng  = MAGIC.png.every((b, i) => buf[i] === b);
    const isWebp = MAGIC.webp.every((b, i) => buf[i] === b);
    if (!isJpeg && !isPng && !isWebp) throw new Error('Invalid image file');

    const buffer = fs.readFileSync(resolvedPath);
    const base64 = buffer.toString('base64');
    const mime = isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg';
    return { success: true, data: `data:${mime};base64,${base64}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('get-app-data-path', async () => app.getPath('userData'));

ipcMain.handle('open-folder', async (_event, folderPath) => {
  const resolvedPath = assertSafePath(folderPath);
  shell.openPath(resolvedPath);
});

ipcMain.handle('get-system-memory', () => {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const cpuCount = os.cpus().length;
  const cpuModel = os.cpus()[0]?.model ?? 'Unknown CPU';
  const platform = process.platform;
  const isAppleSilicon = platform === 'darwin' && process.arch === 'arm64';
  const totalGB = totalMem / (1024 ** 3);

  let speedCategory = 'slow';
  if (isAppleSilicon && totalGB >= 16) speedCategory = 'fast';
  else if (isAppleSilicon && totalGB >= 8) speedCategory = 'medium';
  else if (totalGB >= 32) speedCategory = 'medium';

  return { totalMem, freeMem, cpuCount, cpuModel, platform, isAppleSilicon, totalGB, speedCategory };
});

ipcMain.handle('open-external', (_event, url) => {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Invalid URL'); }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new Error('Only http/https URLs permitted');
  }
  return shell.openExternal(url);
});

ipcMain.handle('export-pdf', async (_event, base64Data) => {
  const saveResult = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Storyboard PDF',
    defaultPath: 'storyboard.pdf',
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  });

  if (saveResult.canceled || !saveResult.filePath) {
    return { success: false, canceled: true };
  }

  try {
    const base64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
    fs.writeFileSync(saveResult.filePath, Buffer.from(base64, 'base64'));
    shell.openPath(path.dirname(saveResult.filePath));
    return { success: true, filePath: saveResult.filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('export-fcpxml', async (_event, xmlString) => {
  const saveResult = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Premiere Pro XML',
    defaultPath: 'storyboard.fcpxml',
    filters: [
      { name: 'Final Cut Pro XML', extensions: ['fcpxml'] },
      { name: 'XML', extensions: ['xml'] },
    ],
  });

  if (saveResult.canceled || !saveResult.filePath) {
    return { success: false, canceled: true };
  }

  try {
    fs.writeFileSync(saveResult.filePath, xmlString, 'utf8');
    shell.openPath(path.dirname(saveResult.filePath));
    return { success: true, filePath: saveResult.filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('export-panel-with-voice', async (_event, { imagePath, voicePath, outputPath }) => {
  try {
    assertSafePath(imagePath);
    assertSafePath(voicePath);
    assertSafePath(outputPath);
    if (!fs.existsSync(imagePath)) return { success: false, error: 'Image file not found' };
    if (!fs.existsSync(voicePath)) return { success: false, error: 'Voice file not found' };
    const ffmpeg = resolveFfmpegBin();
    if (!ffmpeg) return { success: false, error: 'ffmpeg not found' };
    await new Promise((resolve, reject) => {
      const ff = spawn(ffmpeg, [
        '-y',
        '-loop', '1', '-i', imagePath,
        '-i', voicePath,
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v', 'libx264', '-tune', 'stillimage',
        '-c:a', 'aac', '-b:a', '192k',
        '-pix_fmt', 'yuv420p',
        '-shortest',
        outputPath,
      ]);
      ff.stderr.on('data', (d) => process.stderr.write(d));
      ff.on('error', reject);
      ff.on('close', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}`)));
    });
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('export-animatic', async (event, panelList, outputPath) => {
  console.log('[Animatic] Handler called. Panels:', panelList?.length, 'Output:', outputPath);
  try { assertSafePath(outputPath); } catch (e) { return { success: false, error: e.message }; }

  // Resolve ffmpeg: bundled binary first, then system PATH
  const platformBinary = process.platform === 'win32' ? 'ffmpeg-win.exe'
    : process.platform === 'darwin' ? 'ffmpeg-mac'
    : 'ffmpeg-linux';
  const bundledFfmpeg = path.join(process.resourcesPath, 'bin', platformBinary);
  const ffmpegBin = await (async () => {
    if (fs.existsSync(bundledFfmpeg)) return bundledFfmpeg;
    return new Promise((resolve) => {
      const which = process.platform === 'win32' ? 'where' : 'which';
      const probe = spawn(which, ['ffmpeg']);
      let out = '';
      probe.stdout.on('data', (d) => { out += d; });
      probe.on('close', (code) => resolve(code === 0 ? out.trim().split('\n')[0].trim() : null));
      probe.on('error', () => resolve(null));
    });
  })();

  if (!ffmpegBin) {
    return {
      success: false,
      error: 'ffmpeg not found. Bundle it at resources/bin/ffmpeg or install via: brew install ffmpeg',
    };
  }

  const concatFile = path.join(app.getPath('temp'), `imagginary-concat-${Date.now()}.txt`);
  const tempFiles = [];

  try {
    // Resolve each panel to a real file path, writing temp files for data-URL-only panels
    const resolved = [];
    for (const panel of panelList) {
      if (panel.imagePath && fs.existsSync(panel.imagePath)) {
        resolved.push({ imagePath: panel.imagePath, duration: panel.duration });
      } else if (panel.imageData) {
        const tmpPath = path.join(app.getPath('temp'), `imagginary-frame-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
        const b64 = panel.imageData.replace(/^data:image\/[^;]+;base64,/, '');
        fs.writeFileSync(tmpPath, Buffer.from(b64, 'base64'));
        tempFiles.push(tmpPath);
        resolved.push({ imagePath: tmpPath, duration: panel.duration });
      }
    }

    if (resolved.length === 0) {
      return { success: false, error: 'No generated panel images found' };
    }

    // Build concat demuxer file — duplicate last entry to avoid ffmpeg trimming it
    const lines = [];
    for (const { imagePath, duration } of resolved) {
      lines.push(`file '${imagePath.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
      lines.push(`duration ${duration}`);
    }
    const last = resolved[resolved.length - 1];
    lines.push(`file '${last.imagePath.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
    lines.push(`duration ${last.duration}`);
    fs.writeFileSync(concatFile, lines.join('\n'), 'utf8');

    // Pick encoder — prefer VideoToolbox on Apple Silicon for speed
    const encoder = await new Promise((resolve) => {
      const probe = spawn(ffmpegBin, ['-hide_banner', '-encoders']);
      let out = '';
      probe.stdout.on('data', (d) => { out += d; });
      probe.stderr.on('data', (d) => { out += d; });
      probe.on('close', () => {
        if (out.includes('h264_videotoolbox')) resolve('h264_videotoolbox');
        else resolve('libx264');
      });
      probe.on('error', () => resolve('libx264'));
    });

    const pixFmtArgs = encoder === 'h264_videotoolbox' ? [] : ['-pix_fmt', 'yuv420p'];
    const totalDuration = resolved.reduce((s, p) => s + p.duration, 0);

    // Collect per-panel voice tracks with their timeline offsets
    const voiceTracks = [];
    let cumulativeMs = 0;
    for (const panel of panelList) {
      if (panel.voicePath && fs.existsSync(panel.voicePath)) {
        voiceTracks.push({ path: panel.voicePath, delayMs: Math.round(cumulativeMs) });
      }
      cumulativeMs += (panel.duration ?? 3) * 1000;
    }
    const hasVoice = voiceTracks.length > 0;

    // Build args — voice inputs follow the concat input (index 0)
    const voiceInputArgs = voiceTracks.flatMap((t) => ['-i', t.path]);
    let audioArgs = [];
    if (hasVoice) {
      const delayFilters = voiceTracks.map((t, i) =>
        `[${i + 1}:a]adelay=${t.delayMs}|${t.delayMs}[va${i}]`
      );
      const mixInputs = voiceTracks.map((_, i) => `[va${i}]`).join('');
      const filterComplex = `${delayFilters.join(';')};${mixInputs}amix=inputs=${voiceTracks.length}:duration=longest:dropout_transition=0:normalize=0[aout]`;
      audioArgs = ['-filter_complex', filterComplex, '-map', '0:v', '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'];
    }

    const ffmpegArgs = [
      '-y', '-f', 'concat', '-safe', '0', '-i', concatFile,
      ...voiceInputArgs,
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2',
      '-c:v', encoder, ...pixFmtArgs,
      ...audioArgs,
      '-movflags', '+faststart', outputPath,
    ];

    await new Promise((resolve, reject) => {
      const ff = spawn(ffmpegBin, ffmpegArgs);
      let stderrBuf = '';
      ff.stderr.on('data', (data) => {
        stderrBuf += data.toString();
        // Parse time= from ffmpeg progress lines and emit percent
        const match = stderrBuf.match(/time=(\d+):(\d+):(\d+\.\d+)/);
        if (match && totalDuration > 0) {
          const elapsed = parseInt(match[1]) * 3600 + parseInt(match[2]) * 60 + parseFloat(match[3]);
          const percent = Math.min(99, Math.round((elapsed / totalDuration) * 100));
          event.sender.send('animatic-progress', percent);
          stderrBuf = '';
        }
      });
      ff.on('error', reject);
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}`));
      });
    });

    event.sender.send('animatic-progress', 100);
    shell.openPath(path.dirname(outputPath));
    return { success: true, outputPath };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    try { fs.unlinkSync(concatFile); } catch { /* ignore */ }
    for (const tmp of tempFiles) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }
});

// ── Phase 6D — Motion Comic export ──────────────────────────────────────────

/**
 * Maps panel mood keywords to a bundled ambient sound file.
 * Returns an absolute path to the MP3, or null if the file does not exist.
 */
function selectAmbientSound(mood) {
  const m = (mood || '').toLowerCase();
  let name = 'silence.mp3';
  if (m.includes('noir') || m.includes('dark') || m.includes('moody') || m.includes('grim')) name = 'rain.mp3';
  else if (m.includes('exterior') || m.includes('action') || m.includes('tension') || m.includes('wind')) name = 'wind.mp3';
  else if (m.includes('urban') || m.includes('city') || m.includes('street') || m.includes('busy')) name = 'city.mp3';
  else if (m.includes('nature') || m.includes('forest') || m.includes('pastoral') || m.includes('peaceful')) name = 'forest.mp3';

  const soundsDir = app.isPackaged
    ? path.join(process.resourcesPath, 'sounds')
    : path.join(__dirname, '..', 'resources', 'sounds');

  const soundPath = path.join(soundsDir, name);
  return fs.existsSync(soundPath) ? soundPath : null;
}

/**
 * Builds the xfade filter_complex string for N video streams.
 * Each stream must be pre-normalised to the same resolution and fps.
 *
 * For a single clip, returns { filterStr: null, finalLabel: '0:v' }.
 * For N ≥ 2 clips, returns a chained xfade expression and the label of
 * the final output stream.
 */
const XFADE_SECONDS = 0.167;
function buildXfadeFilter(durations, xfadeDur = XFADE_SECONDS) {
  const N = durations.length;
  if (N === 1) return { filterStr: null, finalLabel: '0:v' };

  const parts = [];
  let cumDuration = 0;
  let prevLabel = '0:v';

  for (let i = 0; i < N - 1; i++) {
    cumDuration += durations[i];
    const offset = Math.max(0, cumDuration - (i + 1) * xfadeDur);
    const outLabel = i === N - 2 ? 'vout' : `v${i}${i + 1}`;
    parts.push(`[${prevLabel}][${i + 1}:v]xfade=transition=fade:duration=${xfadeDur}:offset=${offset.toFixed(3)}[${outLabel}]`);
    prevLabel = outLabel;
  }

  return { filterStr: parts.join(';'), finalLabel: 'vout' };
}

ipcMain.handle('export-motion-comic', async (event, { panels, outputPath }) => {
  console.log('[MotionComic] Handler called. Panels:', panels?.length, 'Output:', outputPath);

  const sendProgress = (pct) => {
    try { event.sender.send('motion-comic-progress', pct); } catch { /* window closed */ }
  };

  sendProgress(0);
  try { assertSafePath(outputPath); } catch (e) { return { success: false, error: e.message }; }

  // ── 1. Resolve ffmpeg (bundled binary first) ─────────────────────────────
  const ffmpeg = resolveFfmpegBin();
  console.log('[MotionComic] ffmpeg binary:', ffmpeg);

  // ── 2. Detect encoder ────────────────────────────────────────────────────
  const encoder = await new Promise((resolve) => {
    const probe = spawn(ffmpeg, ['-hide_banner', '-encoders']);
    let out = '';
    probe.stdout.on('data', (d) => { out += d; });
    probe.stderr.on('data', (d) => { out += d; });
    probe.on('close', () => {
      if (out.includes('libx264')) resolve('libx264');
      else if (out.includes('h264_videotoolbox')) resolve('h264_videotoolbox');
      else resolve('libx264');
    });
  });
  const pixFmtArgs = encoder === 'h264_videotoolbox' ? [] : ['-pix_fmt', 'yuv420p'];

  const tempDir = app.getPath('temp');
  const sessionId = Date.now();
  const tempClips = [];
  const tempImageFiles = [];

  try {
    // ── 3. Resolve inputs and create normalised intermediate clips ──────────
    const validPanels = [];

    for (const panel of panels) {
      const hasValidClip = panel.motionClipPath
        && fs.existsSync(panel.motionClipPath)
        && fs.statSync(panel.motionClipPath).size > 1024;

      if (hasValidClip) {
        validPanels.push({ ...panel, resolvedType: 'video', resolvedPath: panel.motionClipPath });
      } else if (panel.imagePath && fs.existsSync(panel.imagePath)) {
        if (panel.motionClipPath) console.warn(`[MotionComic] Panel ${panel.id} clip is missing or corrupt — falling back to still image`);
        validPanels.push({ ...panel, resolvedType: 'still', resolvedPath: panel.imagePath });
      } else if (panel.imageData) {
        const tmpImg = path.join(tempDir, `mc-img-${sessionId}-${validPanels.length}.png`);
        const b64 = panel.imageData.replace(/^data:image\/[^;]+;base64,/, '');
        fs.writeFileSync(tmpImg, Buffer.from(b64, 'base64'));
        tempImageFiles.push(tmpImg);
        validPanels.push({ ...panel, resolvedType: 'still', resolvedPath: tmpImg });
      }
    }

    if (validPanels.length === 0) {
      return { success: false, error: 'No panel images or motion clips found on disk' };
    }

    sendProgress(5);

    const vf = 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24';

    // Convert each panel to a normalised MP4 intermediate
    for (let i = 0; i < validPanels.length; i++) {
      const p = validPanels[i];
      const clipPath = path.join(tempDir, `mc-clip-${sessionId}-${i}.mp4`);
      tempClips.push(clipPath);

      const args =
        p.resolvedType === 'still'
          ? [
              '-y', '-loop', '1', '-i', p.resolvedPath,
              '-t', String(p.duration),
              '-vf', vf,
              '-c:v', encoder, ...pixFmtArgs,
              '-an', clipPath,
            ]
          : [
              // A clip shorter than the panel holds its last frame, so later panels keep their timing.
              '-y', '-i', p.resolvedPath,
              '-t', String(p.duration),
              '-vf', `${vf},tpad=stop_mode=clone:stop_duration=${p.duration}`,
              '-c:v', encoder, ...pixFmtArgs,
              '-an', clipPath,
            ];

      await new Promise((resolve, reject) => {
        const ff = spawn(ffmpeg, args);
        ff.stderr.on('data', (d) => process.stderr.write(d));
        ff.on('error', reject);
        ff.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`ffmpeg clip ${i} exited with code ${code}`));
        });
      });

      // Progress 5–60% across all panel conversions
      sendProgress(5 + Math.round(55 * (i + 1) / validPanels.length));
    }

    // ── 4. Assemble with xfade transitions ───────────────────────────────
    const durations = validPanels.map((p) => p.duration);
    const totalDuration = durations.reduce((a, b) => a + b, 0);
    const { filterStr, finalLabel } = buildXfadeFilter(durations);

    const assembledPath = path.join(tempDir, `mc-assembled-${sessionId}.mp4`);

    const assembleArgs = ['-y'];
    for (const clip of tempClips) assembleArgs.push('-i', clip);

    if (filterStr) {
      assembleArgs.push('-filter_complex', filterStr, '-map', `[${finalLabel}]`);
    } else {
      assembleArgs.push('-map', `${finalLabel}`);
    }

    assembleArgs.push('-c:v', encoder, ...pixFmtArgs, '-an', '-movflags', '+faststart', assembledPath);

    await new Promise((resolve, reject) => {
      const ff = spawn(ffmpeg, assembleArgs);
      ff.stderr.on('data', (data) => {
        process.stderr.write(data);
        const m = data.toString().match(/time=(\d+):(\d+):(\d+\.\d+)/);
        if (m) {
          const t = parseInt(m[1]) * 3600 + parseInt(m[2]) * 60 + parseFloat(m[3]);
          sendProgress(60 + Math.round(30 * Math.min(t / totalDuration, 1)));
        }
      });
      ff.on('error', reject);
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg xfade assembly exited with code ${code}`));
      });
    });

    sendProgress(90);

    // ── 5. Mix ambient sound + per-panel voice tracks ────────────────────
    const dominantMood = validPanels.find((p) => p.mood)?.mood || '';
    const soundPath = selectAmbientSound(dominantMood);

    // Collect voice tracks with their cumulative timeline offset (ms)
    const comicVoiceTracks = [];
    let comicCumulativeMs = 0;
    for (const p of validPanels) {
      if (p.voicePath && fs.existsSync(p.voicePath)) {
        comicVoiceTracks.push({ path: p.voicePath, delayMs: Math.round(comicCumulativeMs) });
      }
      comicCumulativeMs += ((p.duration ?? 3) - XFADE_SECONDS) * 1000; // each fade overlaps two panels
    }
    const hasComicVoice = comicVoiceTracks.length > 0;

    if (!soundPath && !hasComicVoice) {
      // No audio at all — copy assembled video directly
      fs.copyFileSync(assembledPath, outputPath);
    } else {
      // input 0 = assembled video
      // inputs 1..N = voice WAVs (if any)
      // input N+1 = ambient loop (if any)
      const voiceInputArgs = comicVoiceTracks.flatMap((t) => ['-i', t.path]);
      const ambientInputArgs = soundPath ? ['-stream_loop', '-1', '-i', soundPath] : [];
      const ambientIdx = comicVoiceTracks.length + 1;

      let filterComplex;
      if (hasComicVoice && soundPath) {
        const delayFilters = comicVoiceTracks.map((t, i) =>
          `[${i + 1}:a]adelay=${t.delayMs}|${t.delayMs}[cv${i}]`
        );
        const voiceMixInputs = comicVoiceTracks.map((_, i) => `[cv${i}]`).join('');
        filterComplex = [
          ...delayFilters,
          `${voiceMixInputs}amix=inputs=${comicVoiceTracks.length}:duration=longest:dropout_transition=0:normalize=0[vmix]`,
          `[${ambientIdx}:a]volume=-18dB[amb]`,
          `[vmix][amb]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]`,
        ].join(';');
      } else if (hasComicVoice) {
        const delayFilters = comicVoiceTracks.map((t, i) =>
          `[${i + 1}:a]adelay=${t.delayMs}|${t.delayMs}[cv${i}]`
        );
        const voiceMixInputs = comicVoiceTracks.map((_, i) => `[cv${i}]`).join('');
        filterComplex = [
          ...delayFilters,
          `${voiceMixInputs}amix=inputs=${comicVoiceTracks.length}:duration=longest:dropout_transition=0:normalize=0[aout]`,
        ].join(';');
      } else {
        // ambient only — preserved exactly as before
        filterComplex = `[${ambientIdx}:a]volume=-18dB[aout]`;
      }

      const audioMixArgs = [
        '-y',
        '-i', assembledPath,
        ...voiceInputArgs,
        ...ambientInputArgs,
        '-filter_complex', filterComplex,
        '-map', '0:v', '-map', '[aout]',
        '-shortest',
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+faststart',
        outputPath,
      ];

      await new Promise((resolve, reject) => {
        const ff = spawn(ffmpeg, audioMixArgs);
        ff.stderr.on('data', (d) => process.stderr.write(d));
        ff.on('error', reject);
        ff.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`ffmpeg audio mix exited with code ${code}`));
        });
      });
    }

    try { fs.unlinkSync(assembledPath); } catch { /* ignore */ }

    sendProgress(100);
    return { success: true, outputPath };
  } catch (err) {
    console.error('[MotionComic] Error:', err);
    return { success: false, error: err.message };
  } finally {
    for (const tmp of tempClips) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    for (const tmp of tempImageFiles) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }
});

// ── Phase 6C — Motion Library ────────────────────────────────────────────────

/**
 * Return the full clip index from resources/motion_library/index.json.
 * Falls back gracefully if the file doesn't exist (starter-only mode).
 */
ipcMain.handle('get-motion-library-index', async () => {
  try {
    // Look in resources/ relative to the app root (works packaged + dev)
    const candidates = [
      path.join(__dirname, '..', 'resources', 'motion_library', 'index.json'),
      path.join(app.getAppPath(), 'resources', 'motion_library', 'index.json'),
      path.join(process.resourcesPath ?? '', 'motion_library', 'index.json'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, 'utf8');
        const clips = JSON.parse(raw);
        // Attach absolute poseSequencePath to each clip
        const baseDir = path.dirname(p);
        return {
          success: true,
          clips: clips.map((c) => ({
            ...c,
            poseSequencePath: path.join(baseDir, 'clips', c.id, 'pose_sequence.json'),
            thumbnail: null, // renderer will render from pose sequence
          })),
        };
      }
    }
    return { success: false, error: 'Motion library index not found' };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

/**
 * Load a pose_sequence.json for a given clip ID.
 * Searches the bundled resources directory.
 */
ipcMain.handle('get-motion-clip-sequence', async (_event, clipId) => {
  if (!clipId || typeof clipId !== 'string') {
    return { success: false, error: 'Invalid clip ID' };
  }
  // Reject anything that isn't a safe identifier — prevents path traversal via ../
  if (!/^[a-zA-Z0-9_-]+$/.test(clipId)) {
    return { success: false, error: 'Invalid clip ID format' };
  }
  try {
    const candidates = [
      path.join(__dirname, '..', 'resources', 'motion_library', 'clips', clipId, 'pose_sequence.json'),
      path.join(app.getAppPath(), 'resources', 'motion_library', 'clips', clipId, 'pose_sequence.json'),
      path.join(process.resourcesPath ?? '', 'motion_library', 'clips', clipId, 'pose_sequence.json'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, 'utf8');
        return { success: true, sequence: JSON.parse(raw) };
      }
    }
    return { success: false, error: `Pose sequence not found for: ${clipId}` };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

// ── Phase 6E — Video Transfer ────────────────────────────────────────────────

/**
 * Validate a video file for use in Video Transfer.
 * Checks format, duration (max 30s), resolution via ffprobe.
 * Returns metadata + warnings + quality score without extracting frames.
 */
ipcMain.handle('validate-transfer-video', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') {
    return { success: false, error: 'No file path provided' };
  }
  if (!fs.existsSync(filePath)) {
    return { success: false, error: 'File not found' };
  }
  try { assertSafePath(filePath); } catch (e) { return { success: false, error: e.message }; }

  const ext = path.extname(filePath).toLowerCase();
  const supported = ['.mp4', '.mov', '.avi', '.webm', '.gif'];
  if (!supported.includes(ext)) {
    return {
      success: true, valid: false, duration: 0, frameCount: 0, warnings: [],
      estimatedQuality: 0,
      rejectionReason: `Unsupported format "${ext}". Use MP4, MOV, AVI, WebM, or GIF.`,
    };
  }

  const ffprobePath = resolveFfprobePath();

  try {
    // Run ffprobe to get duration, width, height, fps
    const metadata = await new Promise((resolve, reject) => {
      const proc = spawn(ffprobePath, [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_streams',
        '-show_format',
        filePath,
      ], { stdio: 'pipe' });
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('error', (err) => {
        // ffprobe not found — fall back to ffmpeg stderr parsing
        reject(new Error(`ffprobe not available: ${err.message}`));
      });
      proc.on('close', () => {
        try {
          const json = JSON.parse(stdout);
          resolve(json);
        } catch {
          reject(new Error(`ffprobe parse failed: ${stderr.slice(0, 200)}`));
        }
      });
    });

    const videoStream = metadata.streams?.find((s) => s.codec_type === 'video');
    const duration = parseFloat(metadata.format?.duration ?? videoStream?.duration ?? '0');
    const width = parseInt(videoStream?.width ?? '0', 10);
    const height = parseInt(videoStream?.height ?? '0', 10);

    // Rejection check: max duration
    if (duration > 30) {
      return {
        success: true, valid: false,
        duration, frameCount: 0, warnings: [], estimatedQuality: 0,
        rejectionReason: `Video is ${duration.toFixed(1)}s — must be under 30 seconds.`,
      };
    }

    // Quality scoring and warnings
    const warnings = [];
    let quality = 100;

    if (width < 320 || height < 240) {
      warnings.push('Very low resolution — pose extraction may be inaccurate');
      quality -= 30;
    } else if (width < 640 || height < 480) {
      warnings.push('Low resolution — pose quality may be reduced');
      quality -= 15;
    }

    if (duration < 0.5) {
      warnings.push('Very short clip — results may be limited');
      quality -= 20;
    }

    // Estimate fps from stream
    const fpsStr = videoStream?.r_frame_rate ?? videoStream?.avg_frame_rate ?? '24/1';
    const [fpsNum, fpsDen] = fpsStr.split('/').map(Number);
    const fps = fpsDen > 0 ? fpsNum / fpsDen : 24;
    if (fps < 12) {
      warnings.push('Low frame rate — motion may appear choppy');
      quality -= 10;
    }

    const frameCount = Math.round(duration * Math.min(fps, 24));

    return {
      success: true,
      valid: true,
      duration,
      frameCount,
      warnings,
      estimatedQuality: Math.max(0, Math.min(100, quality)),
    };
  } catch (err) {
    console.warn('[VideoTransfer] ffprobe failed:', err.message);
    return {
      success: true,
      valid: false,
      duration: 0,
      frameCount: 0,
      warnings: [],
      estimatedQuality: 0,
      rejectionReason: 'Could not read video metadata — please reinstall the app or contact support.',
    };
  }
});

// ── License / Dodo Payments ───────────────────────────────────────────────────

const SUPABASE_URL      = _cfg('SUPABASE_URL');
const SUPABASE_ANON_KEY = _cfg('SUPABASE_ANON_KEY');

function getLicensePath() {
  return path.join(app.getPath('userData'), 'imagginary-license.json');
}

// In packaged builds the real secret is baked in by scripts/write-config.js from
// the LICENSE_HMAC_SECRET CI secret.  In local dev we allow a clearly-labelled
// insecure placeholder so development doesn't require the production secret.
// An empty string (e.g. CI secret missing from a misconfigured run) is treated
// identically to absent — never fall back silently to a forgeable string.
const _rawHmacSecret = _cfg('LICENSE_HMAC_SECRET');
const LICENSE_HMAC_SECRET = (_rawHmacSecret && _rawHmacSecret.length > 0)
  ? _rawHmacSecret
  : (app.isPackaged ? null : 'LOCAL_DEV_ONLY_INSECURE_SECRET');

if (!LICENSE_HMAC_SECRET && app.isPackaged) {
  console.error('[FATAL] LICENSE_HMAC_SECRET is not configured in a packaged build — license signing cannot proceed securely.');
  dialog.showErrorBox(
    'Configuration Error',
    'Imagginary could not start due to a missing security configuration.\nPlease reinstall the app or contact support@imagginary.com.'
  );
  app.quit();
}

function signLicense(obj) {
  if (!LICENSE_HMAC_SECRET) {
    throw new Error('License signing unavailable — security configuration missing');
  }
  const { _sig: _removed, ...payload } = obj;
  const body = JSON.stringify(payload);
  const sig = createHmac('sha256', LICENSE_HMAC_SECRET).update(body).digest('hex');
  return { ...payload, _sig: sig };
}

function verifyLicense(obj) {
  if (!LICENSE_HMAC_SECRET) return false; // fail closed — never fail open
  if (!obj || typeof obj !== 'object') return false;
  const { _sig: sig, ...payload } = obj;
  if (!sig) return false;
  const body = JSON.stringify(payload);
  const expected = createHmac('sha256', LICENSE_HMAC_SECRET).update(body).digest('hex');
  try {
    return timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

// ── Credit Store (electron-store — not accessible from renderer/DevTools) ─────

const store = new ElectronStore();

const cloud = createCloudClient({
  url: SUPABASE_URL,
  anonKey: SUPABASE_ANON_KEY,
  getLicenseKey: () => readLicense()?.key ?? null,
  // Chromium's network stack: follows the system proxy and certificate settings.
  fetchFn: (...args) => electronNet.fetch(...args),
  onBalance: (b) => {
    const credits = {
      subscriptionCredits: b.subscription_credits ?? 0,
      topUpCredits: b.topup_credits ?? 0,
      nextCreditAt: b.next_credit_at ? Date.parse(b.next_credit_at) : null,
      loraRunsUsed: b.lora_runs_used ?? 0,
      loraRunsLimit: b.lora_runs_limit ?? 0,
    };
    store.set('credits', credits);
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('credits-changed', credits);
  },
});

function readLicense() {
  try {
    const license = JSON.parse(fs.readFileSync(getLicensePath(), 'utf8'));
    if (!verifyLicense(license)) return null;
    if (license.expiresAt && Date.now() > license.expiresAt) return null;
    const { _sig: _removed, ...clean } = license;
    return clean;
  } catch {
    return null;
  }
}

function writeLicense(license) {
  fs.writeFileSync(getLicensePath(), JSON.stringify(signLicense(license), null, 2), 'utf8');
}

registerCloudHandlers({
  ipcMain, shell, store, cloud, assertSafePath, resolveFfmpegBin, resolveFfprobePath,
  fetchFn: (...args) => electronNet.fetch(...args),
  config: _cfg,
  userDataDir: () => app.getPath('userData'),
  tempDir: () => app.getPath('temp'),
  license: { read: readLicense, write: writeLicense },
});

registerVoiceHandlers({
  ipcMain, app, resolveEdgeTtsBin, resolveFfmpegBin,
  resolvePip: () => {
    const pip = process.platform === 'win32'
      ? path.join(os.homedir(), 'ComfyUI', 'venv', 'Scripts', 'pip.exe')
      : path.join(os.homedir(), 'ComfyUI', 'venv', 'bin', 'pip');
    return fs.existsSync(pip) ? pip : 'pip3';
  },
  findResource: (...parts) => [
    path.join(process.resourcesPath ?? '', ...parts),
    path.join(__dirname, '..', 'resources', ...parts),
  ].find((p) => fs.existsSync(p)) ?? null,
});

ipcMain.handle('get-license', () => readLicense());

ipcMain.handle('clear-license', () => {
  try {
    const p = getLicensePath();
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return { success: true };
  } catch {
    return { success: true }; // idempotent
  }
});

// ── Voice and media tools ───────────────────────────────────────

/**
 * Resolve the edge-tts binary: ComfyUI venv first, then system PATH.
 */
function resolveEdgeTtsBin() {
  const isWin = process.platform === 'win32';
  const venvBin = isWin
    ? path.join(os.homedir(), 'ComfyUI', 'venv', 'Scripts', 'edge-tts.exe')
    : path.join(os.homedir(), 'ComfyUI', 'venv', 'bin', 'edge-tts');
  if (fs.existsSync(venvBin)) return venvBin;
  return 'edge-tts'; // fall back to system PATH (e.g. anaconda3)
}

/**
 * Resolve the bundled ffmpeg binary.
 */
function resolveFfmpegBin() {
  const platformBinary = process.platform === 'win32' ? 'ffmpeg-win.exe'
    : process.platform === 'darwin' ? 'ffmpeg-mac'
    : 'ffmpeg-linux';
  const bundled = path.join(process.resourcesPath ?? '', 'bin', platformBinary);
  if (fs.existsSync(bundled)) return bundled;
  return 'ffmpeg'; // fall back to system PATH
}

/**
 * Resolve the bundled ffprobe binary.
 */
function resolveFfprobePath() {
  const platformBinary = process.platform === 'win32' ? 'ffprobe-win.exe'
    : process.platform === 'darwin' ? 'ffprobe-mac'
    : 'ffprobe-linux';
  const bundled = path.join(process.resourcesPath ?? '', 'bin', platformBinary);
  if (fs.existsSync(bundled)) return bundled;
  return 'ffprobe'; // fall back to system PATH
}

ipcMain.handle('get-custom-voices', () => {
  const voices = store.get('customVoices', []);
  return { success: true, voices };
});

ipcMain.handle('save-custom-voice', (_event, { voice }) => {
  if (!voice?.id) return { success: false, error: 'voice.id required' };
  const existing = store.get('customVoices', []);
  const updated = [...existing.filter(v => v.id !== voice.id), voice];
  store.set('customVoices', updated);
  return { success: true };
});

ipcMain.handle('delete-custom-voice', (_event, { voiceId }) => {
  if (!voiceId) return { success: false, error: 'voiceId required' };
  const existing = store.get('customVoices', []);
  store.set('customVoices', existing.filter(v => v.id !== voiceId));
  return { success: true };
});

ipcMain.handle('read-file-as-base64', (_event, filePath) => {
  try {
    const resolvedPath = assertSafePath(filePath);
    const stat = fs.statSync(resolvedPath);
    if (stat.size > MAX_FILE_SIZE) throw new Error('File too large (max 50MB)');
    const buf = fs.readFileSync(resolvedPath);
    return buf.toString('base64');
  } catch { return null; }
});

ipcMain.handle('delete-file', (_event, filePath) => {
  try {
    const resolvedPath = assertSafePath(filePath);
    if (fs.existsSync(resolvedPath)) fs.unlinkSync(resolvedPath);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ── ControlNet OpenPose model — check + download ─────────────────────────────

ipcMain.handle('check-controlnet-openpose', async () => {
  const modelPath = path.join(os.homedir(), 'ComfyUI', 'models', 'controlnet', 'control_v11p_sd15_openpose.pth');
  return { installed: fs.existsSync(modelPath) };
});

ipcMain.handle('download-controlnet-openpose', async (event) => {
  const controlnetDir = path.join(os.homedir(), 'ComfyUI', 'models', 'controlnet');
  const modelPath = path.join(controlnetDir, 'control_v11p_sd15_openpose.pth');

  if (fs.existsSync(modelPath)) {
    return { success: true, alreadyInstalled: true };
  }

  fs.mkdirSync(controlnetDir, { recursive: true });

  const url = 'https://huggingface.co/lllyasviel/ControlNet-v1-1/resolve/main/control_v11p_sd15_openpose.pth';

  try {
    await streamDownload(url, modelPath, (downloaded, total) => {
      const pct = total > 0 ? Math.round((downloaded / total) * 100) : 0;
      const mb = (downloaded / 1024 / 1024).toFixed(1);
      try { event.sender.send('controlnet-download-progress', { pct, mb }); } catch { /* ignore */ }
    });

    // Validate — a valid .pth file is binary, not an HTML error page
    const firstByte = Buffer.alloc(1);
    const fd = fs.openSync(modelPath, 'r');
    try {
      fs.readSync(fd, firstByte, 0, 1, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (firstByte[0] === 0x3c) {
      fs.unlinkSync(modelPath);
      return { success: false, error: 'Download failed — server returned an error page. Please try again.' };
    }

    return { success: true, alreadyInstalled: false };
  } catch (err) {
    try { if (fs.existsSync(modelPath + '.download')) fs.unlinkSync(modelPath + '.download'); } catch { /* ignore */ }
    return { success: false, error: err.message };
  }
});

// ── Custom styles ─────────────────────────────────────────────────────────────

ipcMain.handle('get-custom-styles', () => {
  const styles = store.get('customStyles', []);
  return { success: true, styles };
});

ipcMain.handle('save-custom-style', (_event, { style }) => {
  if (!style?.id) return { success: false, error: 'style.id required' };
  const existing = store.get('customStyles', []);
  const updated = [...existing.filter(s => s.id !== style.id), style];
  store.set('customStyles', updated);
  return { success: true };
});

ipcMain.handle('delete-custom-style', (_event, { styleId }) => {
  if (!styleId) return { success: false, error: 'styleId required' };
  const existing = store.get('customStyles', []);
  const target = existing.find(s => s.id === styleId);

  // Delete LoRA file from userData/loras/ (primary copy)
  if (target?.loraPath) {
    try {
      assertSafePath(target.loraPath);
      if (fs.existsSync(target.loraPath)) fs.unlinkSync(target.loraPath);
    } catch (err) {
      console.warn('[LoRA] Could not delete loraPath:', target.loraPath, err.message);
    }
  }

  // Also remove the copy from ComfyUI's models/loras/ directory
  if (target?.loraName) {
    // Sanitize loraName before joining into a path — the store is renderer-writable
    // so a crafted loraName with ../ could traverse outside models/loras/
    if (!/^[a-zA-Z0-9_-]+$/.test(target.loraName)) {
      console.warn('[LoRA] Refusing to delete invalid loraName:', target.loraName);
    } else {
      const comfyLoraPath = path.join(os.homedir(), 'ComfyUI', 'models', 'loras', `${target.loraName}.safetensors`);
      try {
        if (fs.existsSync(comfyLoraPath)) fs.unlinkSync(comfyLoraPath);
      } catch (err) {
        console.warn('[LoRA] Could not delete ComfyUI copy:', comfyLoraPath, err.message);
      }
    }
  }

  store.set('customStyles', existing.filter(s => s.id !== styleId));
  return { success: true };
});
