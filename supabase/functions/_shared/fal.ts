import { CloudError, refused } from './errors.ts';

export interface FalJob { status_url: string; response_url: string; cancel_url: string | null }

export type FalState =
  | { state: 'queued' | 'running'; position?: number }
  | { state: 'done'; output: Record<string, any> }
  | { state: 'failed'; error: string }
  | { state: 'gone' };

const MAX_MEDIA_BYTES = 40 * 1024 * 1024;

/** Only files that were uploaded to, or produced by, our provider are accepted as inputs. */
export function assertFalUrl(value: unknown, name: string): string {
  let host = '';
  try {
    const u = new URL(String(value));
    if (u.protocol === 'https:') host = u.hostname;
  } catch { /* handled below */ }
  if (!/(^|\.)fal\.(media|ai|run)$/.test(host)) throw new CloudError('bad_request', `${name} must be an uploaded file`);
  return String(value);
}

const CONTENT_RULES = 'The image and video service did not make this because of its content rules. A milder description may work.';

function describe(body: string): string {
  try {
    const j = JSON.parse(body);
    if (Array.isArray(j.detail) && j.detail.some((x: any) => x?.type === 'content_policy_violation')) return CONTENT_RULES;
    const d = Array.isArray(j.detail) ? j.detail.map((x: any) => x?.msg).filter(Boolean).join('; ') : j.detail ?? j.error ?? j.message;
    return d ? String(d).slice(0, 300) : 'no details'; // not the reply itself: it can repeat what the customer wrote
  } catch { /* not JSON */ }
  return body.slice(0, 200) || 'no details';
}

/** Fal describes a failed job as {"detail": [{"type": "…"}]}. A failing gateway sends something else. */
function isJobError(body: string): boolean {
  try { return Array.isArray(JSON.parse(body).detail) && JSON.parse(body).detail.some((x: any) => typeof x?.type === 'string'); } catch { return false; }
}

const ONE_DAY = 86_400;

export function falClient(apiKey: string, fetchFn: typeof fetch) {
  const auth = { Authorization: `Key ${apiKey}` };
  return {
    async createUpload(contentType: string, fileName: string): Promise<{ upload_url: string; file_url: string }> {
      const r = await fetchFn('https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3', {
        method: 'POST',
        // What users upload is only needed while their job runs.
        headers: { ...auth, 'Content-Type': 'application/json', 'X-Fal-Object-Lifecycle': JSON.stringify({ expiration_duration_seconds: ONE_DAY }) },
        body: JSON.stringify({ content_type: contentType, file_name: fileName }),
      });
      if (!r.ok) throw refused('The upload service', r.status, describe(await r.text()));
      return await r.json();
    },

    /**
     * `keep`: store the result for good, for trained styles. Everything else is fetched by the app at once, so Fal
     * deletes the file after a day and keeps no history of the request. By default it keeps that for 90 days.
     */
    async submit(model: string, input: Record<string, unknown>, keep = false): Promise<FalJob> {
      const r = await fetchFn(`https://queue.fal.run/${model}`, {
        method: 'POST',
        headers: {
          ...auth, 'Content-Type': 'application/json',
          'X-Fal-Object-Lifecycle-Preference': JSON.stringify({ expiration_duration_seconds: keep ? null : ONE_DAY }),
          ...(keep ? {} : { 'X-Fal-Store-IO': '0' }),
        },
        body: JSON.stringify(input),
      });
      const text = await r.text();
      if (!r.ok) throw refused('The image and video service', r.status, describe(text));
      const j = JSON.parse(text);
      if (!j.status_url || !j.response_url) throw new CloudError('provider', 'The image and video service sent an incomplete reply', 502);
      return { status_url: j.status_url, response_url: j.response_url, cancel_url: j.cancel_url ?? null };
    },

    /** Throws on temporary errors, so the caller keeps polling. */
    async poll(job: { status_url: string; response_url: string }): Promise<FalState> {
      const r = await fetchFn(job.status_url, { headers: auth });
      if (r.status === 404) return { state: 'gone' };
      if (!r.ok && r.status !== 202) throw new CloudError('provider_busy', `Status check failed (${r.status})`, 503);
      const s = await r.json();
      if (s.status === 'IN_QUEUE') return { state: 'queued', position: s.queue_position };
      if (s.status === 'IN_PROGRESS') return { state: 'running' };
      if (s.status !== 'COMPLETED') return { state: 'failed', error: `Unexpected status ${s.status}` };
      if (s.error) return { state: 'failed', error: String(s.error).slice(0, 300) };

      const out = await fetchFn(job.response_url, { headers: auth });
      const text = await out.text();
      if (out.status >= 500 || out.status === 429) {
        // A finished job can fail for good with a 5xx, and then every new check gives the same answer.
        if (isJobError(text)) return { state: 'failed', error: 'The image and video service had a problem with this one. Please try again.' };
        throw new CloudError('provider_busy', `Result check failed (${out.status})`, 503);
      }
      if (!out.ok) return { state: 'failed', error: [401, 402, 403].includes(out.status) ? refused('The image and video service', out.status, describe(text)).message : describe(text) };
      return { state: 'done', output: JSON.parse(text) };
    },

    async cancel(url: string | null): Promise<'canceled' | 'too_late'> {
      if (!url) return 'too_late';
      const r = await fetchFn(url, { method: 'PUT', headers: auth });
      // 200: removed from the queue. 202: already running, so it will still be billed.
      return r.status === 200 ? 'canceled' : 'too_late';
    },

    async download(url: string): Promise<Uint8Array> {
      const r = await fetchFn(url);
      if (!r.ok) throw new CloudError('bad_request', 'The uploaded file could not be read');
      if (Number(r.headers.get('content-length') ?? 0) > MAX_MEDIA_BYTES) throw new CloudError('too_large', 'The file is too large (40 MB maximum)');
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length > MAX_MEDIA_BYTES) throw new CloudError('too_large', 'The file is too large (40 MB maximum)');
      return bytes;
    },
  };
}
