/**
 * Talks to the Imagginary backend (Supabase function `cloud`).
 *
 * No provider keys live in the app. The backend holds them, takes credits when a
 * job starts and gives them back if it fails. This file has no Electron imports,
 * so the tests can run it against the real backend code.
 */

export class CloudError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** These send nothing that the user made, so they work before the user has confirmed their age. */
const WITHOUT_AGE = new Set(['activate', 'balance', 'redeem_topup', 'status', 'cancel']);

const RETRYABLE = new Set(['provider_busy', 'network', 'internal', 'license_check']);

/** A finished file is already paid for, so the app keeps trying for about ten minutes. */
const DOWNLOAD_TRIES = 20;
const UPLOAD_TRIES = 3;
/** Files stay at the provider for a day. */
const KEPT_MS = 12 * 3600_000;

export function createCloudClient({
  url, getLicenseKey, isAdult = () => true, onBalance = () => {}, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), quietMs = 20_000,
}) {
  /** One request to the backend. Throws CloudError with a message that can be shown as is. */
  async function call(action, body = {}, { timeoutMs = 60_000, licenseKey = getLicenseKey() } = {}) {
    if (!url) throw new CloudError('not_configured', 'Cloud features are not set up in this build');
    if (!licenseKey) throw new CloudError('no_license', 'This needs a Pro or Studio license');
    if (!WITHOUT_AGE.has(action) && !isAdult()) throw new CloudError('age', 'The cloud is only for people who are 18 or older. If you are, restart the app and confirm it.');
    let res;
    let data;
    try {
      res = await fetchFn(`${url}/functions/v1/cloud`, {
        method: 'POST',
        // No Supabase key: the server lets everyone in and checks the license. A wrong key would be turned away.
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, action, license_key: licenseKey }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      data = await res.json().catch(() => null);
    } catch {
      throw new CloudError('network', 'The cloud service could not be reached. Check your internet connection.');
    }
    if (!res.ok || !data) {
      throw new CloudError(data?.code ?? 'internal', data?.error ?? `The cloud service failed (${res.status}). Please try again.`);
    }
    if (data.balance) onBalance(data.balance);
    return data;
  }

  /** Sends a file straight to storage and returns its URL. */
  async function upload(bytes, contentType, fileName) {
    const { upload_url, file_url } = await call('upload_url', { content_type: contentType, file_name: fileName });
    let res = null;
    for (let i = 0; i < UPLOAD_TRIES && !res; i++) {
      if (i) await sleep(2000 * i);
      // At least a minute, and longer for large files: 50 KB a second is a very slow connection.
      const signal = AbortSignal.timeout(60_000 + Math.ceil(bytes.length / 50));
      try { res = await fetchFn(upload_url, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes, signal }); } catch { /* try again */ }
    }
    if (!res) throw new CloudError('network', 'The upload was interrupted. Check your internet connection.');
    if (!res.ok) throw new CloudError('upload', `The file could not be uploaded (${res.status})`);
    return file_url;
  }

  /**
   * Waits for a started job. Short connection problems do not end the wait.
   * Progress is a real state (queued / running), with a time-based percentage.
   */
  async function wait(generationId, { signal, onProgress = () => {}, expectedMs = 90_000, timeoutMs = 20 * 60_000, intervalMs = 3000 } = {}) {
    const started = Date.now();
    const canceled = new Promise((r) => signal?.addEventListener('abort', r, { once: true }));
    for (;;) {
      if (signal?.aborted) {
        await call('cancel', { generation_id: generationId }).catch(() => {});
        throw new CloudError('canceled', 'Canceled');
      }
      let s = null;
      try {
        s = await call('status', { generation_id: generationId }, { timeoutMs: 20_000 });
      } catch (e) {
        if (!RETRYABLE.has(e.code)) throw e;
      }
      if (s?.status === 'succeeded') return s.result;
      if (s?.status === 'failed') throw new CloudError('failed', `${String(s.error || 'The generation failed').replace(/[.\s]+$/, '')}. Your credits were returned.`);
      if (s?.status === 'canceled') throw new CloudError('canceled', 'Canceled');
      // While the connection is down, nobody knows whether the job is done: giving up then could waste a paid one.
      if (Date.now() - started > (s ? timeoutMs : 10 * timeoutMs)) {
        await call('cancel', { generation_id: generationId }).catch(() => {});
        throw new CloudError('timeout', 'This is taking much longer than usual, so it was stopped. Please try again.');
      }
      const pct = s?.status === 'queued' ? 10 : Math.min(90, 15 + ((Date.now() - started) / expectedMs) * 75);
      onProgress(Math.round(pct), s?.status === 'queued'
        ? (s.position ? `Waiting in line (${s.position} ahead)…` : 'Waiting in line…')
        : 'Generating…');
      // Cancel must not wait for the next check: the credits only come back while the job is in line.
      await Promise.race([sleep(intervalMs), canceled]);
    }
  }

  /** Reads a file. A slow connection may take its time, but one that says nothing for `quietMs` counts as lost. */
  async function readFile(fileUrl) {
    const lost = new AbortController();
    const soon = (step) => {
      let timer;
      const silence = new Promise((_, reject) => { timer = setTimeout(() => { lost.abort(); reject(new Error('No answer')); }, quietMs); });
      return Promise.race([step, silence]).finally(() => clearTimeout(timer));
    };
    const res = await soon(fetchFn(fileUrl, { signal: lost.signal }));
    if (!res.ok) return { refused: true };
    const reader = res.body.getReader(), parts = [];
    for (;;) {
      const { done, value } = await soon(reader.read());
      if (done) return { bytes: Buffer.concat(parts) };
      parts.push(value);
    }
  }

  async function download(fileUrl, { signal, onProgress = () => {} } = {}) {
    let refusals = 0;
    for (let i = 0; i < DOWNLOAD_TRIES && refusals < 3; i++) {
      if (signal?.aborted) throw new CloudError('canceled', 'Canceled');
      if (i) { onProgress(93, 'Downloading… The connection is weak, trying again.'); await sleep(Math.min(15_000, 1500 * i)); }
      try {
        const { bytes, refused } = await readFile(fileUrl);
        if (bytes) return bytes;
        if (refused) refusals++;
      } catch { /* the connection broke: try again */ }
    }
    throw new CloudError('download', 'This is finished and paid for, but the connection is too weak to download it. Try exactly the same again before you close the app: it will not cost anything more.');
  }

  /** Finished jobs that could not be downloaded. The same request gets them without paying again. */
  const kept = new Map();

  /** Submit, wait and download. */
  async function run(feature, params, opts = {}) {
    const request = JSON.stringify([getLicenseKey(), feature, params]);
    let job = kept.get(request);
    if (!job || Date.now() - job.at > KEPT_MS) {
      const { generation_id } = await call('submit', { feature, params }, { timeoutMs: 120_000 });
      job = { url: (await wait(generation_id, opts)).url, at: Date.now() };
      kept.set(request, job);
    }
    opts.onProgress?.(93, 'Downloading…');
    const bytes = await download(job.url, opts);
    kept.delete(request);
    return bytes;
  }

  return { call, upload, wait, download, run };
}

export function dataUrlToBuffer(data) {
  if (typeof data !== 'string' || !data) throw new CloudError('bad_request', 'There is no image to send. Generate a panel first.');
  return Buffer.from(data.replace(/^data:[^,]*,/, ''), 'base64');
}

export function imageType(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return 'image/png';
}
