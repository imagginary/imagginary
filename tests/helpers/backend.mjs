/**
 * The real backend code with an in-memory database and stand-in providers, so every
 * cloud feature can be tested without accounts, keys or cost.
 *
 * memoryDb() repeats the rules of supabase/migrations/002_accounts_and_generations.sql.
 * If you change one, change the other.
 */
import fs from 'node:fs';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { handleCloud } from '../../supabase/functions/_shared/cloud.ts';
import { jsonHandler } from '../../supabase/functions/_shared/http.ts';

const schemas = JSON.parse(fs.readFileSync(new URL('../fixtures/fal-schemas.json', import.meta.url), 'utf8'));
const DAY = 86_400_000;

export const PRO_PRODUCT = 'pdt_0NfSlPakjsXHejKSZgxND';
export const STUDIO_PRODUCT = 'pdt_0NfSlpx2ktThlKQivLq6X';

export function memoryDb(now = () => Date.now()) {
  const accounts = new Map();
  const generations = new Map();
  const topups = new Map();
  const usage = new Map();
  const iso = (t = now()) => new Date(t).toISOString();
  const copy = (x) => (x ? structuredClone(x) : null);
  const addMonth = (t) => { const d = new Date(t); const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); return +d; };

  return {
    accounts, generations, topups,
    async getAccount(key) { return copy(accounts.get(key)); },
    async findAccount(by) {
      const all = [...accounts.values()].filter((a) => (by.subscription_id ? a.subscription_id === by.subscription_id : !!by.customer_id && a.customer_id === by.customer_id));
      return copy(all.sort((x, y) => x.status.localeCompare(y.status))[0]);
    },
    async linkAccount(a) {
      const old = accounts.get(a.key);
      accounts.set(a.key, {
        license_key: a.key, status: 'active', subscription_credits: 0, topup_credits: 0, lora_runs_used: 0, next_credit_at: null, validated_at: null, ...old,
        tier: a.tier, lora_runs_limit: a.loraRuns, customer_id: a.customerId ?? old?.customer_id ?? null,
        subscription_id: a.subscriptionId ?? old?.subscription_id ?? null, email: a.email ?? old?.email ?? null,
      });
      for (const prev of accounts.values()) {
        const sameSub = a.subscriptionId && prev.subscription_id === a.subscriptionId;
        const sameCustomer = a.customerId && prev.customer_id === a.customerId && prev.status === 'inactive';
        if (prev.license_key === a.key || !prev.topup_credits || !(sameSub || sameCustomer)) continue;
        accounts.get(a.key).topup_credits += prev.topup_credits;
        prev.topup_credits = 0;
        for (const t of topups.values()) if (t.key === prev.license_key) t.key = a.key;
      }
    },
    async setStatus(key, status, validated) {
      const a = accounts.get(key);
      if (!a) return;
      if (status === 'active' && a.status === 'inactive' && a.next_credit_at && Date.parse(a.next_credit_at) < now()) a.next_credit_at = iso();
      a.status = status;
      if (validated) a.validated_at = iso();
    },
    async accrue(key, monthly, loraRuns, rollover) {
      const a = accounts.get(key);
      if (!a) return;
      let due = a.next_credit_at ? Date.parse(a.next_credit_at) : now();
      let months = 0;
      while (due <= now() + DAY && months < 120) { months++; due = addMonth(due); }
      if (!months) return;
      a.subscription_credits = Math.max(a.subscription_credits, Math.min(a.subscription_credits + months * monthly, rollover * monthly));
      Object.assign(a, { lora_runs_used: 0, lora_runs_limit: loraRuns, next_credit_at: iso(due) });
    },
    async addTopup(key, credits, ref) {
      if (topups.has(ref)) return false;
      topups.set(ref, { key, credits, reversed: false });
      const a = accounts.get(key);
      if (a) a.topup_credits += credits;
      return true;
    },
    async reverseTopup(ref) {
      const t = topups.get(ref);
      if (!t || t.reversed) return;
      t.reversed = true;
      const a = accounts.get(t.key);
      a.topup_credits = Math.max(0, a.topup_credits - t.credits);
    },
    async reserve(key, feature, cost, model) {
      const a = accounts.get(key);
      if (!a || a.subscription_credits + a.topup_credits < cost) return { error: 'credits' };
      if (feature === 'lora' && a.lora_runs_used >= a.lora_runs_limit) return { error: 'lora_limit' };
      const sub = Math.min(cost, a.subscription_credits);
      a.subscription_credits -= sub;
      a.topup_credits -= cost - sub;
      if (feature === 'lora') a.lora_runs_used++;
      const id = randomUUID();
      generations.set(id, {
        id, license_key: key, feature, cost, from_subscription: sub, from_topup: cost - sub, status: 'reserved', model,
        status_url: null, response_url: null, cancel_url: null, result: null, error: null, created_at: iso(),
      });
      return { id };
    },
    async refund(id, status, error) {
      const g = generations.get(id);
      if (!g || !['reserved', 'running'].includes(g.status)) return false;
      Object.assign(g, { status, error });
      const a = accounts.get(g.license_key);
      a.subscription_credits += g.from_subscription;
      a.topup_credits += g.from_topup;
      if (g.feature === 'lora') a.lora_runs_used = Math.max(0, a.lora_runs_used - 1);
      return true;
    },
    async updateGeneration(id, patch) { Object.assign(generations.get(id), patch); },
    async complete(id, result) {
      const g = generations.get(id);
      if (!['reserved', 'running'].includes(g.status)) return false;
      Object.assign(g, { status: 'succeeded', result });
      return true;
    },
    async getGeneration(id, key) { const g = generations.get(id); return g?.license_key === key ? copy(g) : null; },
    async openGenerations(key, olderThan) {
      return [...generations.values()].filter((g) => g.license_key === key && ['reserved', 'running'].includes(g.status) && g.created_at < olderThan).map(({ id, status }) => ({ id, status }));
    },
    async bumpUsage(key, kind, limit) {
      const k = `${key}|${kind}|${iso().slice(0, 10)}`;
      usage.set(k, (usage.get(k) ?? 0) + 1);
      return usage.get(k) <= limit;
    },
  };
}

/** Problems a real Fal endpoint would find in this request, from its published schema. */
export function schemaProblems(model, input) {
  const schema = schemas[model];
  if (!schema) return [`unknown model ${model}`];
  const problems = schema.required.filter((k) => input[k] === undefined).map((k) => `${k} is missing`);
  for (const [k, value] of Object.entries(input)) {
    const prop = schema.props[k];
    if (!prop) { problems.push(`${k} is not a parameter of ${model}`); continue; }
    if (prop.enum && typeof value === 'string' && !prop.enum.includes(value)) problems.push(`${k}: ${value} is not allowed`);
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
    const types = (prop.types ?? []).map((t) => (/^[A-Z]/.test(t) ? 'object' : t)); // named types are objects
    if (types.length && !types.includes(type) && !(type === 'integer' && types.includes('number'))) problems.push(`${k} should be ${types.join(' or ')}, not ${type}`);
  }
  return problems;
}

/**
 * Stand-in for Fal, Dodo, DeepSeek, Gemini, Cartesia and ElevenLabs.
 * `media`: files returned as results. `fail[model]`: makes a job end with this error.
 * `stuck`: jobs stay in the queue.
 */
export function providers({ media = {}, licenses = [], polls = 0 } = {}) {
  const jobs = new Map();
  const files = new Map();
  const requests = [];
  const p = { jobs, files, requests, licenses, fail: {}, stuck: false, down: false };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const result = (model) => {
    // Only the fields the published schema promises, so a renamed field breaks the tests.
    const all = {
      lora_file: { url: 'https://v3.fal.media/result/style.safetensors' }, diffusers_lora_file: { url: 'https://v3.fal.media/result/style.safetensors' },
      video: { url: 'https://v3.fal.media/result/clip.mp4' }, images: [{ url: 'https://v3.fal.media/result/image.png' }], has_nsfw_concepts: [false],
    };
    return Object.fromEntries((schemas[model]?.returns ?? []).filter((k) => all[k]).map((k) => [k, all[k]]));
  };

  p.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const text = typeof init.body === 'string' ? init.body : null;
    const body = text ? JSON.parse(text) : init.body;
    requests.push({ url: url.href, method, headers: new Headers(init.headers), body });
    if (p.down) throw new TypeError('fetch failed');

    if (url.host === 'rest.fal.ai') {
      const id = randomUUID();
      const file_url = `https://v3.fal.media/files/${id}/${body.file_name}`;
      return json({ upload_url: `https://v3.fal.media/upload/${id}/${body.file_name}`, file_url });
    }
    if (url.host.endsWith('fal.media')) {
      if (method === 'PUT') { files.set(url.pathname.replace('/upload/', '/files/'), Buffer.from(body)); return new Response(''); }
      const file = files.get(url.pathname) ?? media[url.pathname.split('/').pop()];
      return file ? new Response(file) : new Response('not found', { status: 404 });
    }
    if (url.host === 'queue.fal.run') {
      const [, id, what] = url.pathname.match(/requests\/([^/]+)(?:\/(\w+))?/) ?? [];
      if (method === 'POST') {
        const model = url.pathname.slice(1);
        const problems = schemaProblems(model, body);
        if (problems.length) return json({ detail: problems.map((msg) => ({ msg })) }, 422);
        const job = randomUUID();
        jobs.set(job, { model, input: body, polls: 0, canceled: false });
        const base = `https://queue.fal.run/fal-ai/x/requests/${job}`;
        return json({ request_id: job, status_url: `${base}/status`, response_url: base, cancel_url: `${base}/cancel` });
      }
      const job = jobs.get(id);
      if (!job) return json({ detail: 'not found' }, 404);
      if (what === 'cancel') {
        if (!p.stuck) return json({ status: 'ALREADY_COMPLETED' }, 400);
        job.canceled = true;
        return json({ status: 'CANCELLATION_REQUESTED' }, 200);
      }
      if (what === 'status') {
        if (p.stuck) return json({ status: 'IN_QUEUE', queue_position: 2 });
        return json({ status: job.polls++ < polls ? 'IN_PROGRESS' : 'COMPLETED' });
      }
      return p.fail[job.model] ? json({ detail: p.fail[job.model] }, 422) : json(result(job.model));
    }
    if (url.host.endsWith('dodopayments.com')) {
      if (url.pathname === '/licenses/validate') return json({ valid: licenses.some((l) => l.key === body.license_key && l.status === 'active') });
      if (url.pathname === '/license_keys') return json({ items: licenses });
      return json({ email: 'buyer@example.com' });
    }
    if (url.host === 'api.deepseek.com') return json({ choices: [{ finish_reason: 'stop', message: { content: p.parse?.(body) ?? '{}' } }] });
    if (url.host === 'generativelanguage.googleapis.com') return json({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'The person raises the right arm.' }] } }] });
    if (url.host === 'api.cartesia.ai') return url.pathname === '/voices/clone' ? json({ id: 'voice-123' }) : new Response(media['voice.wav'] ?? Buffer.alloc(4000));
    if (url.host === 'api.elevenlabs.io') return url.pathname.endsWith('/add') ? json({ voice_id: 'eleven-1' }) : new Response(media['voice.wav'] ?? Buffer.alloc(4000));
    throw new Error(`Unexpected request to ${url.host}`);
  };
  return p;
}

export const ENV = {
  FAL_API_KEY: 'fal', DEEPSEEK_API_KEY: 'deepseek', GEMINI_API_KEY: 'gemini', CARTESIA_API_KEY: 'cartesia', DODO_API_KEY: 'dodo',
  DODO_STARTER_CREDITS_URL: 'https://checkout.dodopayments.com/buy/pdt_starter1', DODO_STANDARD_CREDITS_URL: 'https://checkout.dodopayments.com/buy/pdt_standard1',
  DODO_POWER_CREDITS_URL: 'https://checkout.dodopayments.com/buy/pdt_power1',
};

export const license = (key, product_id, extra = {}) => ({
  id: `lic_${key}`, key, status: 'active', product_id, customer_id: `cus_${key}`, subscription_id: `sub_${key}`, payment_id: `pay_${key}`, expires_at: null, ...extra,
});

/** Everything handleCloud needs. `clock.now` can be moved to test months passing. */
export function backend(options = {}) {
  const clock = { now: Date.parse('2027-01-10T12:00:00Z') };
  const now = () => clock.now;
  const provider = providers({
    licenses: [license('PRO', PRO_PRODUCT), license('STUDIO', STUDIO_PRODUCT), license('PACK', 'pdt_standard1', { subscription_id: null })], ...options,
  });
  const db = memoryDb(now);
  const env = { ...ENV, ...options.env };
  const deps = { db, env: (k) => env[k], fetch: provider.fetch, now };
  const call = (action, license_key = 'PRO', body = {}) => handleCloud({ ...body, action, license_key }, deps);
  return { clock, provider, db, deps, call };
}

/** The same backend behind HTTP, at the address the app expects from Supabase. */
export function serve(b, port = 0) {
  const handler = jsonHandler((body) => handleCloud(body, b.deps));
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const r = await handler(new Request(`http://localhost${req.url}`, { method: req.method, headers: { 'Content-Type': 'application/json' }, body: req.method === 'POST' ? body : undefined }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
