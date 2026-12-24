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

export function createCloudClient({ url, anonKey, getLicenseKey, isAdult = () => true, onBalance = () => {}, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  /** One request to the backend. Throws CloudError with a message that can be shown as is. */
  async function call(action, body = {}, { timeoutMs = 60_000, licenseKey = getLicenseKey() } = {}) {
    if (!url || !anonKey) throw new CloudError('not_configured', 'Cloud features are not set up in this build');
    if (!licenseKey) throw new CloudError('no_license', 'This needs a Pro or Studio license');
    if (!WITHOUT_AGE.has(action) && !isAdult()) throw new CloudError('age', 'The cloud is only for people who are 18 or older. If you are, restart the app and confirm it.');
    let res;
    let data;
    try {
      res = await fetchFn(`${url}/functions/v1/cloud`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anonKey, Authorization: `Bearer ${anonKey}` },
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
    let res;
    try {
      res = await fetchFn(upload_url, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes });
    } catch {
      throw new CloudError('network', 'The upload was interrupted. Check your internet connection.');
    }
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
        s = await call('status', { generation_id: generationId });
      } catch (e) {
        if (!RETRYABLE.has(e.code)) throw e;
      }
      if (s?.status === 'succeeded') return s.result;
      if (s?.status === 'failed') throw new CloudError('failed', `${String(s.error || 'The generation failed').replace(/[.\s]+$/, '')}. Your credits were returned.`);
      if (s?.status === 'canceled') throw new CloudError('canceled', 'Canceled');
      if (Date.now() - started > timeoutMs) {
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

  async function download(fileUrl) {
    let res;
    try { res = await fetchFn(fileUrl); } catch { res = null; }
    // The job is already paid for, so try once more before giving up.
    if (!res?.ok) { await sleep(1500); try { res = await fetchFn(fileUrl); } catch { res = null; } }
    if (!res?.ok) throw new CloudError('download', 'The result is ready but could not be downloaded. Check your connection and try again.');
    return Buffer.from(await res.arrayBuffer());
  }

  /** Submit, wait and download. */
  async function run(feature, params, opts = {}) {
    const { generation_id } = await call('submit', { feature, params }, { timeoutMs: 120_000 });
    const result = await wait(generation_id, opts);
    opts.onProgress?.(93, 'Downloading…');
    return await download(result.url);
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
