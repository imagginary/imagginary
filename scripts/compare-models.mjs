/**
 * Draws the same storyboard shots with several models and puts the results side by side.
 * Uses your own Fal.ai key and costs real money, so it shows the price first and only runs with --yes.
 *
 *   npm run compare-models                                  what it would run, and the price
 *   FAL_KEY=... npm run compare-models -- --yes             pictures
 *   FAL_KEY=... npm run compare-models -- --yes --clips     pictures and clips
 *   ... --image my-panel.png                                edits and animates your own panel
 *
 * The page is saved in model-comparison/index.html.
 */
import fs from 'node:fs';
import path from 'node:path';
import { scenePrompt } from '../supabase/functions/_shared/cloud.ts';
import { FEATURES } from '../supabase/functions/_shared/pricing.ts';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const KEY = process.env.FAL_KEY;
const OUT = path.resolve(option('--out') ?? 'model-comparison');
const SIZE = { width: 1280, height: 720 };
const STYLE = 'storyboard art, ink sketch, black and white, bold lines, high contrast, film storyboard panel';

const SHOTS = [
  ['Two people, one action', `Medium shot, a detective in a trench coat hands a wet envelope to a teenage girl under a neon sign, rain, night, low angle, ${STYLE}`],
  ['Hands and a small object', `Close-up, two hands lighting a match over a torn map on a kitchen table, one candle, ${STYLE}`],
  ['Wide shot with depth', `Extreme wide shot, a lone rider crosses a frozen lake toward a burning village at dawn, tiny figure, vast sky, ${STYLE}`],
];
const SAME_CHARACTER = 'Create a new picture with the character shown in image 1. Keep the face, hair, build and clothing the same as in the reference. Scene: wide shot, the character runs down a spiral staircase, seen from above';
const POSE = 'Redraw image 1 so that its main character kneels on one knee and points to the left. Keep the same character, clothing, background, lighting, framing and drawing style as image 1.';
const MOTION = 'The character slowly turns the head and looks into the camera, rain keeps falling, slow push in';

const text = (id, usd, more = {}) => ({ id, usd, input: (prompt) => ({ prompt, image_size: SIZE, output_format: 'png', ...more }) });
const PICTURES = [
  text('fal-ai/flux/schnell', 0.003, { num_inference_steps: 4 }),
  text('fal-ai/flux-2/turbo', 0.008),
  { id: 'blackforestlabs/flux-3.1/fast/text-to-image', usd: 0.015, input: (prompt) => ({ prompt, aspect_ratio: '16:9', resolution: '1k', output_format: 'png' }) },
  text('meta/muse-image-2', 0.01),
];
const EDITS = [
  { id: 'fal-ai/flux-2/klein/9b/edit', usd: 0.022, input: (prompt, url) => ({ prompt, image_urls: [url], output_format: 'png' }) },
  { id: 'blackforestlabs/flux-3.1/fast/edit-image', usd: 0.015, input: (prompt, url) => ({ prompt, image_urls: [url], output_format: 'png' }) },
  { id: 'meta/muse-image-2/edit', usd: 0.01, input: (prompt, url) => ({ prompt, image_urls: [url], image_size: SIZE, output_format: 'png' }) },
];
const CLIPS = [
  { id: 'fal-ai/wan/v2.2-a14b/image-to-video/turbo', usd: 0.1, input: (prompt, image_url) => ({ prompt, image_url, resolution: '720p' }) },
  { id: 'minimax/h3-max-turbo/image-to-video', usd: 0.228, input: (prompt, image_url) => ({ prompt, image_url, resolution: '768P', duration: 5 }) },
  { id: 'meta/muse-video-2/image-to-video', usd: 0.4, input: (prompt, image_url) => ({ prompt, image_url, resolution: '720p', duration: 5 }) },
];

const tests = [
  ...SHOTS.map(([title, prompt]) => ({ title, prompt, models: PICTURES })),
  { title: 'Same character in a new scene', prompt: SAME_CHARACTER, models: EDITS, needsImage: true },
  { title: 'New pose', prompt: POSE, models: EDITS, needsImage: true },
  ...(flag('--clips') ? [{ title: 'Motion', prompt: MOTION, models: CLIPS, needsImage: true, video: true }] : []),
];
const total = tests.flatMap((t) => t.models).reduce((sum, m) => sum + m.usd, 0);
const inUse = new Set(Object.values(FEATURES).map((f) => f.model));

console.log(`\n${tests.length} tests, about $${total.toFixed(2)} on your Fal.ai account:\n`);
for (const t of tests) console.log(`  ${t.title}\n    ${t.models.map((m) => `${m.id} ($${m.usd})${inUse.has(m.id) ? ' *' : ''}`).join('\n    ')}`);
console.log('\n  * used by Imagginary now');
if (!flag('--clips')) console.log('  Add --clips to compare motion clips as well.');
if (!flag('--yes')) { console.log('\nNothing was run. Set FAL_KEY and add --yes to start.\n'); process.exit(0); }
if (!KEY) { console.error('\nFAL_KEY is not set.\n'); process.exit(1); }

const auth = { Authorization: `Key ${KEY}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function generate(model, input) {
  const started = Date.now();
  const r = await fetch(`https://queue.fal.run/${model}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 300)}`);
  const job = await r.json();
  while (Date.now() - started < 10 * 60_000) {
    await sleep(1500);
    const s = await fetch(job.status_url, { headers: auth });
    if (!s.ok && s.status !== 202) continue;
    const status = await s.json();
    if (status.status !== 'COMPLETED') continue;
    const out = await fetch(job.response_url, { headers: auth });
    if (!out.ok) throw new Error((await out.text()).slice(0, 300));
    const result = await out.json();
    const url = result.video?.url ?? result.images?.[0]?.url;
    if (!url) throw new Error('No result');
    return { url, seconds: (Date.now() - started) / 1000 };
  }
  throw new Error('No result after 10 minutes');
}

fs.mkdirSync(OUT, { recursive: true });
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function runTest(test, index, image) {
  return Promise.all(test.models.map(async (m) => {
    try {
      const { url, seconds } = await generate(m.id, m.input(test.video || test.prompt === POSE ? test.prompt : scenePrompt(test.prompt), image));
      const file = `${index + 1}-${m.id.replace(/\W+/g, '-')}.${test.video ? 'mp4' : 'png'}`;
      fs.writeFileSync(path.join(OUT, file), Buffer.from(await (await fetch(url)).arrayBuffer()));
      console.log(`  done    ${test.title}: ${m.id} (${seconds.toFixed(0)} s)`);
      return { m, file, url, seconds };
    } catch (e) {
      console.log(`  failed  ${test.title}: ${m.id}: ${e.message}`);
      return { m, error: e.message };
    }
  }));
}

console.log('');
const results = await Promise.all(tests.map((t, i) => (t.needsImage ? null : runTest(t, i))));
const own = option('--image');
const source = own
  ? `data:image/${path.extname(own).slice(1).replace('jpg', 'jpeg')};base64,${fs.readFileSync(own).toString('base64')}`
  : results[0].filter((r) => r.url).at(-1)?.url;
if (source) await Promise.all(tests.map(async (t, i) => { if (t.needsImage) results[i] = await runTest(t, i, source); }));
else console.log('  The edits and clips were skipped: no picture to start from.');

const card = (test) => ({ m, file, seconds, error }) => `<figure>${
  error ? `<p class="error">${escape(error)}</p>` : test.video ? `<video src="${file}" controls loop></video>` : `<a href="${file}"><img src="${file}" alt=""></a>`
}<figcaption><b>${escape(m.id)}</b>${inUse.has(m.id) ? ' <mark>in use</mark>' : ''}<br>$${m.usd}${seconds ? ` · ${seconds.toFixed(0)} s` : ''}</figcaption></figure>`;
fs.writeFileSync(path.join(OUT, 'index.html'), `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Model comparison</title><style>
body{font:15px/1.5 system-ui;margin:32px;background:#111;color:#eee}h2{margin:40px 0 4px}p{color:#aaa;max-width:90ch;margin:0 0 12px}
section>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}figure{margin:0}img,video{width:100%;border-radius:6px;display:block}
figcaption{padding:6px 0;color:#bbb}mark{background:#7c3aed;color:#fff;border-radius:4px;padding:0 6px}.error{color:#f99;padding:16px;border:1px solid #633;border-radius:6px}
</style><h1>Model comparison</h1>${tests.map((t, i) => (results[i] ? `<section><h2>${escape(t.title)}</h2><p>${escape(t.prompt)}</p><div>${results[i].map(card(t)).join('')}</div></section>` : '')).join('')}</html>`);
console.log(`\nOpen ${path.join(OUT, 'index.html')}\n`);
