/**
 * Every cloud action the app can ask for. All provider keys stay here.
 *
 * Money rules:
 *  - credits are taken when a job is submitted, never by the app;
 *  - they are given back, once, if the job fails, is refused or is canceled in time;
 *  - prices that depend on length are measured here, not reported by the app.
 */
import { CloudError, refused } from './errors.ts';
import type { Account, Db, Generation } from './db.ts';
import { assertFalUrl, falClient } from './fal.ts';
import { dodoClient, productResolver } from './dodo.ts';
import { mediaSeconds } from './media.ts';
import {
  BEST_PANEL_MODEL, BEST_REFERENCES, bestSize, cloudSize, creditCost, DAILY_LIMITS, FEATURES, MAX_REFERENCES, PLANS, ROLLOVER_MONTHS, STYLE_PANEL_MODEL, TOPUPS,
} from './pricing.ts';
import type { DailyKind, Feature } from './pricing.ts';

export interface Deps {
  db: Db;
  env: (key: string) => string | undefined;
  fetch: typeof fetch;
  now: () => number;
}

type Body = Record<string, any>;

const DAY = 24 * 60 * 60 * 1000;
/** Second choice last. A shot is read for every panel, so it goes to the cheapest model that reads it well. */
const SCRIPT_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash'];
const SHOT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash'];
const MOTION_MODELS = ['gemini-3.6-flash'];
const LEAST_THINKING: Record<string, string> = { 'gemini-3.8-flash': 'low', 'gemini-3.6-flash': 'minimal', 'gemini-3.5-flash-lite': 'minimal' };
const CARTESIA_VERSION = '2026-08-14';
const CARTESIA_MODEL = 'sonic-3.6';

const UPLOAD_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'audio/wav', 'audio/mpeg', 'application/zip',
]);

function need(deps: Deps, key: string, feature: string): string {
  const v = deps.env(key);
  if (!v) throw new CloudError('not_configured', `${feature} is not available on this server yet`, 503);
  return v;
}

function text(value: unknown, name: string, max: number): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw new CloudError('bad_request', `${name} is required`);
  return s.slice(0, max);
}

/** Local models use "(subject:1.4)" to add weight; cloud models would read it as words. */
export function cleanPrompt(prompt: string): string {
  return prompt.replace(/\(([^()]*?):\s*\d+(?:\.\d+)?\)/g, '$1').replace(/\s*,(\s*,)+/g, ',').replace(/\s{2,}/g, ' ').trim();
}

/** Style words that make picture models draw a storyboard sheet, with captions and notes, instead of the shot. */
const SHEET_WORDS: [from: string, to: string][] = [
  ['professional storyboard art', 'detailed film illustration, realistic proportions'],
  ['storyboard art', 'rough pen-and-ink drawing, realistic proportions'],
  ['professional storyboard', ''],
  ['film storyboard panel', ''],
  ['film noir storyboard', 'film noir illustration'],
  ['animation keyframe storyboard', 'frame from a hand-drawn animated film'],
  ['game cinematic previs storyboard', 'game cinematic still'],
  ['graphic novel panel', 'graphic novel illustration'],
  ['sequential art', ''],
  ['strong panel composition', 'strong composition'],
];

/** Takes those words out of the style part. Done here, so saved projects and older app versions get it too. */
export function withoutSheetWords(prompt: string): string {
  const plain = SHEET_WORDS.reduce((s, [from, to]) => s.replace(new RegExp(`(^|[,.:]\\s*)${from}(?=\\s*(?:[,.]|$))`, 'gi'), `$1${to}`), prompt);
  return cleanPrompt(plain).replace(/([:.]) ?, */g, '$1 ').replace(/^[\s,]+|[\s,]+(?=\.?$)/g, '');
}

/** A prompt for one clean picture, without lettering that would end up in exports and clips. */
export function scenePrompt(prompt: string): string {
  // "Dutch angle" once gave a hospital with Dutch signs.
  const scene = withoutSheetWords(prompt).replace(/\bdutch (angle|tilt|shot)/gi, 'tilted camera $1');
  // "Navy blue sweatshirt" once turned an ink drawing blue. Only the style decides this: a black and white cat can be in a colour film.
  const style = scene.slice(Math.max(0, scene.lastIndexOf('Style:')));
  const grey = /\bblack[- ]and[- ]white\b/i.test(style) ? ' The whole picture is black, white and grey only: a colour named above just says how light or dark that thing is.' : '';
  return `${scene}${/[.!?]["'”’]?$/.test(scene) ? '' : '.'}${grey} Fill the whole image with this one scene: it runs off all four edges, and no blank paper shows around it. Do not add captions, titles, panel numbers, notes, arrows, frame borders or signatures. Show only the people the description speaks of; in a place it calls empty or deserted there is nobody else, not even far away. Unless described otherwise, everyone has a complete, natural body: both arms and both legs, down to the hands and feet wherever these are in the picture. Things on the ground stand clear of people's feet. Lettering may appear only on things in the scene, such as signs. It is in the language of this description, unless that names a country or city where people write another.`;
}

const FAR = /\b(wide|full|long|master|establishing|aerial)[- ](shot|angle|view)|\bfull[- ](body|length|figure)|\bbird'?s[- ]eye|\bpanoram|\b(far away|from a distance|in the distance)\b/i;

/** For the standard model, which likes to step back and show the whole room. Shots that want distance stay as they are. */
export function closePrompt(prompt: string): string {
  const scene = scenePrompt(prompt);
  if (FAR.test(prompt)) return scene;
  return `${scene} Place the camera close, as a film does: the people and what they do fill most of the picture, and of the place around them you see only what the description needs. Faces, hands and everything the description names stay inside the picture.`;
}

// ── Accounts ────────────────────────────────────────────────────────────────

/** Loads the account behind a licence key, checking the key with Dodo at most once a day. */
export async function requireAccount(key: unknown, deps: Deps, opts: { force?: boolean } = {}): Promise<Account> {
  const license = typeof key === 'string' ? key.trim() : '';
  if (!license || license.length > 200) throw new CloudError('no_license', 'This needs a Pro or Studio license', 403);
  const { db } = deps;
  const dodo = dodoClient(deps.env('DODO_API_KEY') ?? '', deps.env('DODO_API_BASE') || 'https://live.dodopayments.com', deps.fetch);
  let account = await db.getAccount(license);

  const checkedAt = account?.validated_at ? Date.parse(account.validated_at) : 0;
  // Inactive keys are re-checked every time, so a renewed plan works again at once.
  if (opts.force || !account || account.status !== 'active' || deps.now() - checkedAt > DAY) {
    let valid: boolean | null = null;
    try { valid = await dodo.isValid(license); } catch (e) { console.error('[license]', (e as Error).message); }

    if (valid === null) {
      // Dodo is unreachable: known, active customers keep working for a week.
      if (!account || account.status !== 'active' || deps.now() - checkedAt > 7 * DAY) {
        throw new CloudError('license_check', 'Your license could not be checked right now. Please try again in a minute.', 503);
      }
    } else if (!valid) {
      if (account && account.status === 'active') await db.setStatus(license, 'inactive', true);
      throw new CloudError('license_inactive', 'This license key is not active', 403);
    } else {
      // First sight of this key, or a row an older version created without knowing the plan.
      if (!account || !account.validated_at) {
        need(deps, 'DODO_API_KEY', 'License activation');
        const record = await dodo.findKey(license);
        const product = record && productResolver(deps.env)(record.product_id);
        if (!record || product?.kind !== 'plan') {
          throw new CloudError('license_unknown', product?.kind === 'topup'
            ? 'This is a credit top-up code. Activate your Pro or Studio license first, then redeem it.'
            : 'This key does not belong to a Pro or Studio plan', 403);
        }
        await db.linkAccount({
          key: license, tier: product.tier, loraRuns: PLANS[product.tier].loraRuns, customerId: record.customer_id,
          subscriptionId: record.subscription_id, email: await dodo.customerEmail(record.customer_id),
        });
      }
      await db.setStatus(license, 'active', true);
      account = await db.getAccount(license);
    }
  }
  if (!account) throw new CloudError('license_unknown', 'This license key was not found', 403);

  if (!account.next_credit_at || Date.parse(account.next_credit_at) <= deps.now()) {
    const plan = PLANS[account.tier];
    await db.accrue(license, plan.monthlyCredits, plan.loraRuns, ROLLOVER_MONTHS);
    account = (await db.getAccount(license)) ?? account;
  }
  return account;
}

function balanceOf(a: Account) {
  return {
    tier: a.tier,
    email: a.email,
    subscription_credits: a.subscription_credits,
    topup_credits: a.topup_credits,
    monthly_credits: PLANS[a.tier].monthlyCredits,
    next_credit_at: a.next_credit_at,
    lora_runs_used: a.lora_runs_used,
    lora_runs_limit: a.lora_runs_limit,
  };
}

async function freshBalance(a: Account, deps: Deps) {
  return balanceOf((await deps.db.getAccount(a.license_key)) ?? a);
}

async function daily(a: Account, kind: DailyKind, deps: Deps) {
  if (!await deps.db.bumpUsage(a.license_key, kind, DAILY_LIMITS[kind])) {
    throw new CloudError('daily_limit', 'You have reached the daily limit for this. It resets at midnight UTC.', 429);
  }
}

// ── Building jobs ───────────────────────────────────────────────────────────

interface Job { model: string; cost: number; input: Record<string, unknown> }

async function measured(url: string, feature: Feature, what: string, deps: Deps): Promise<number> {
  const seconds = mediaSeconds(await falClient('', deps.fetch).download(url));
  if (seconds === null) throw new CloudError('bad_media', `The ${what} could not be read. Please try another file.`);
  const max = FEATURES[feature].maxUnits;
  if (seconds > max + 0.25) throw new CloudError('too_long', `The ${what} is ${seconds.toFixed(1)} s long; the limit is ${max} s`);
  return Math.min(seconds, max);
}

const ONE_POSE = 'Image 2 is a pose skeleton. Redraw image 1 so that its main character takes exactly the pose of that skeleton. The skeleton shows only the pose: the character keeps the size and place in the frame that they have in image 1. Keep the same character, clothing, background, lighting, framing and drawing style as image 1. Do not draw the skeleton.';
const TWO_POSES = 'Image 2 shows the pose skeletons of two people. Redraw image 1 so that its two characters take exactly these poses together: the character on the left of image 1 takes the pose of the left skeleton, and the character on the right takes the pose of the right skeleton. How close they are and where they touch follow the skeletons. Each character stays on their own side and keeps their own face, hair and clothing: do not mix them up, and do not add or remove anyone. Keep the same background, lighting and drawing style as image 1. Do not draw the skeletons.';

const images = (numbers: number[]) => (numbers.length === 1 ? `image ${numbers[0]}` : `images ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`);

/** For the next panel of a scene: `refs` character pictures come first, then finished panels of the scene. */
function nextPanelPrompt(refs: number, samePlace: boolean[], words: string): string {
  const all = samePlace.map((_, i) => refs + i + 1), here = all.filter((_, i) => samePlace[i]), elsewhere = all.filter((_, i) => !samePlace[i]);
  return [
    refs ? `In ${images(Array.from({ length: refs }, (_, i) => i + 1))} you see reference pictures of characters. Keep their face, hair, build and clothing, but take neither colours nor drawing style from there.` : '',
    `In ${images(all)} you see ${all.length > 1 ? 'finished panels' : 'a finished panel'} of a film. Make the next panel of the same film: a new picture from its own camera position, not a copy of their framing, poses or expressions.`,
    'People who appear again look exactly the same: same face, same hair, same build, and the same clothes down to colour, collar and sleeves.',
    here.length ? `The place is the one in ${images(here)}: keep its furniture, doors, windows, walls and light, and everything large that stands there. What is on the left stays on the left and what is on the right stays on the right, unless the description says that we look from the other side.` : '',
    elsewhere.length ? `What you see in ${images(elsewhere)} is a different place: take only the people from there, and the things they still have with them if the description names them.` : '',
    'Things people have with them, such as a bag, keep their look, colour and size. They stay in the same hand, or on the same side of that person, unless the description says otherwise.',
    'Keep the style and tones of these panels. Where they differ from the following description, the description is right.',
    `The new panel: ${words}`,
  ].filter(Boolean).join(' ');
}

interface Pictures { refs: string[]; earlier: { url: string; samePlace: boolean }[] }

/** The pictures a panel is drawn from: its characters first, then finished panels of the same scene. */
function picturesOf(p: Body, max = MAX_REFERENCES): Pictures {
  const refs = (Array.isArray(p.reference_urls) ? p.reference_urls : []).slice(0, max).map((u: unknown) => assertFalUrl(u, 'Character image'));
  const earlier = (Array.isArray(p.earlier_panels) && !p.scene_url ? p.earlier_panels : []).slice(0, max - refs.length)
    .map((e: any) => ({ url: assertFalUrl(e?.url, 'Earlier panel'), samePlace: e?.same_place === true }));
  return { refs, earlier };
}

/** The words for a new panel, with what the model has to know about its pictures. */
function panelPrompt({ refs, earlier }: Pictures, words: string): string {
  if (earlier.length) return nextPanelPrompt(refs.length, earlier.map((e) => e.samePlace), words);
  if (!refs.length) return words;
  const who = refs.length === 1 ? 'the character shown in image 1' : `the characters shown in images 1 to ${refs.length}`;
  return `Create a new picture with ${who}. Keep the face, hair, build and clothing the same as in the reference, but take neither its colours nor its drawing style: the style named below decides those, also whether the picture is black and white. Scene: ${words}`;
}

async function buildJob(feature: Feature, p: Body, a: Account, deps: Deps): Promise<Job> {
  const { model } = FEATURES[feature];
  switch (feature) {
    case 'panel': {
      const words = text(p.prompt, 'prompt', 4000);
      const cost = creditCost('panel');
      if (!p.lora_url) return { model, cost, input: { prompt: closePrompt(words), image_size: cloudSize(p.width, p.height, a.tier === 'studio'), output_format: 'png' } };
      const scale = Math.min(2, Math.max(0.1, Number(p.lora_scale) || 1));
      return {
        model: STYLE_PANEL_MODEL, cost,
        input: { prompt: withoutSheetWords(words), image_size: cloudSize(p.width, p.height, false), loras: [{ path: assertFalUrl(p.lora_url, 'Style'), scale }], output_format: 'png' },
      };
    }
    case 'character_panel': {
      const pictures = picturesOf(p), { refs, earlier } = pictures;
      if (!refs.length && !earlier.length) throw new CloudError('bad_request', 'A character image is required');
      const words = text(p.prompt, 'prompt', 3500);
      // With a finished drawing of the scene (made in a trained style), only its characters are redrawn.
      const scene = p.scene_url ? [assertFalUrl(p.scene_url, 'Scene')] : [];
      const prompt = scene.length
        ? `Image 1 is a finished drawing. ${refs.length === 1 ? 'Image 2 is a reference picture of its character' : `Images 2 to ${refs.length + 1} are reference pictures of its characters`}. Redraw each of these characters in image 1 with exactly the face, age, hair, build and clothing of their reference picture. Keep everything else in image 1 as it is: composition, poses, background, light, and above all its drawing style and its colours. Do not copy the style or the colours of the reference pictures. What image 1 shows: ${scenePrompt(words)}`
        : panelPrompt(pictures, closePrompt(words));
      return {
        model, cost: creditCost('character_panel'),
        input: {
          prompt,
          image_urls: [...scene, ...refs, ...earlier.map((e) => e.url)], image_size: cloudSize(p.width, p.height, a.tier === 'studio'), output_format: 'png',
        },
      };
    }
    case 'best_panel': {
      const pictures = picturesOf(p, BEST_REFERENCES);
      const image_urls = [...pictures.refs, ...pictures.earlier.map((e) => e.url)];
      return {
        model: image_urls.length ? model : BEST_PANEL_MODEL, cost: creditCost('best_panel'),
        input: {
          prompt: panelPrompt(pictures, scenePrompt(text(p.prompt, 'prompt', 3500))), ...(image_urls.length ? { image_urls } : {}),
          image_size: bestSize(p.width, p.height), quality: 'medium', output_format: 'png', // "high" costs four times as much
        },
      };
    }
    case 'inpaint':
      return {
        model, cost: creditCost('inpaint'),
        input: {
          prompt: `Image 2 is a copy of image 1 with one area marked in red. Edit image 1, and change only what is inside that area: ${withoutSheetWords(text(p.prompt, 'prompt', 3000))}. What you add must fit completely inside the area, at a natural size for the scene. Match the perspective, light and drawing style of image 1. Everything outside the area stays exactly as it is in image 1, with the same framing. Do not draw any red marking.`,
          image_urls: [assertFalUrl(p.image_url, 'Image'), assertFalUrl(p.marked_url, 'Marked image')], output_format: 'png',
        },
      };
    case 'pose':
      return {
        model, cost: creditCost('pose'),
        input: {
          prompt: `${p.people === 2 ? TWO_POSES : ONE_POSE} ${cleanPrompt(String(p.prompt ?? '')).slice(0, 1500)}`.trim(),
          image_urls: [assertFalUrl(p.image_url, 'Image'), assertFalUrl(p.pose_url, 'Pose')], output_format: 'png',
        },
      };
    case 'motion':
      return {
        model, cost: creditCost('motion'),
        input: {
          prompt: cleanPrompt(text(p.prompt, 'prompt', 3000)), image_url: assertFalUrl(p.image_url, 'Image'),
          resolution: '768P', duration: 5, generate_audio: true, enable_safety_checker: true,
        },
      };
    case 'motion_premium':
      return {
        model, cost: creditCost('motion_premium'),
        input: {
          prompt: cleanPrompt(text(p.prompt, 'prompt', 3000)), image_url: assertFalUrl(p.image_url, 'Image'),
          resolution: '720p', duration: 5,
        },
      };
    case 'motion_transfer': {
      const image_url = assertFalUrl(p.image_url, 'Image');
      const video_url = assertFalUrl(p.video_url, 'Video');
      const seconds = await measured(video_url, feature, 'video', deps);
      const prompt = `${cleanPrompt(String(p.prompt ?? '')).slice(0, 2000)} The drawing style and the colours of the picture stay the same.`.trim();
      // 'image' keeps the way the character faces in the panel, and takes videos of up to 10 seconds.
      return { model, cost: creditCost(feature, seconds), input: { image_url, video_url, prompt, character_orientation: 'image' } };
    }
    case 'lipsync': {
      const image_url = assertFalUrl(p.image_url, 'Image');
      const audio_url = assertFalUrl(p.audio_url, 'Voice line');
      const seconds = await measured(audio_url, feature, 'voice line', deps);
      const prompt = cleanPrompt(String(p.prompt ?? '')).slice(0, 1000);
      return { model, cost: creditCost(feature, seconds), input: { image_url, audio_url, ...(prompt ? { prompt } : {}) } };
    }
    case 'lora': {
      if (a.tier !== 'studio') throw new CloudError('studio_only', 'Style training needs a Studio plan', 403);
      const trigger = text(p.trigger_word, 'Trigger word', 60);
      return {
        model, cost: creditCost('lora'),
        input: { images_data_url: assertFalUrl(p.data_url, 'Training images'), trigger_phrase: trigger, auto_captioning: 'Style', steps: 800 },
      };
    }
    default:
      throw new CloudError('bad_request', `Unknown feature: ${feature}`);
  }
}

function resultOf(feature: string, out: Record<string, any>): Record<string, unknown> {
  if (Array.isArray(out.has_nsfw_concepts) && out.has_nsfw_concepts[0] === true) {
    throw new CloudError('blocked', 'The image was blocked by the content filter. Try a different description.');
  }
  const url = feature === 'lora' ? out.lora_file?.url : out.video?.url ?? out.images?.[0]?.url ?? out.image?.url;
  if (!url) throw new CloudError('provider', 'The service finished without a result');
  return { url };
}

// ── Actions ─────────────────────────────────────────────────────────────────

export async function submit(feature: Feature, params: Body, account: Account, deps: Deps) {
  if (!FEATURES[feature] || feature === 'voice') throw new CloudError('bad_request', `Unknown feature: ${feature}`);
  const fal = falClient(need(deps, 'FAL_API_KEY', FEATURES[feature].label), deps.fetch);
  const job = await buildJob(feature, params ?? {}, account, deps);
  const id = await take(account, feature, job.cost, job.model, deps);
  try {
    const urls = await fal.submit(job.model, job.input, feature === 'lora');
    await deps.db.updateGeneration(id, { status: 'running', ...urls });
  } catch (e) {
    await deps.db.refund(id, 'failed', (e as Error).message);
    throw e;
  }
  return { generation_id: id, cost: job.cost, balance: await freshBalance(account, deps) };
}

async function take(a: Account, feature: Feature, cost: number, model: string, deps: Deps): Promise<string> {
  const r = await deps.db.reserve(a.license_key, feature, cost, model);
  if ('id' in r) return r.id;
  if (r.error === 'lora_limit') throw new CloudError('lora_limit', 'You have used all style trainings for this month', 402);
  const now = await freshBalance(a, deps);
  throw new CloudError('insufficient_credits', `This needs ${cost} credit${cost === 1 ? '' : 's'} and you have ${now.subscription_credits + now.topup_credits}.`, 402);
}

export async function status(id: string, account: Account, deps: Deps) {
  const g = await deps.db.getGeneration(id, account.license_key);
  if (!g) throw new CloudError('not_found', 'This generation was not found', 404);
  if (g.status === 'running') {
    const fal = falClient(need(deps, 'FAL_API_KEY', 'Generation'), deps.fetch);
    const s = await fal.poll({ status_url: g.status_url!, response_url: g.response_url! });
    if (s.state === 'queued' || s.state === 'running') return { status: s.state, position: 'position' in s ? s.position : undefined };
    try {
      if (s.state !== 'done') throw new Error(s.state === 'gone' ? 'The job no longer exists at the provider' : s.error);
      const result = resultOf(g.feature, s.output);
      await deps.db.complete(g.id, result);
    } catch (e) {
      await deps.db.refund(g.id, 'failed', (e as Error).message);
    }
  }
  const done = (await deps.db.getGeneration(id, account.license_key)) as Generation;
  return {
    status: done.status === 'reserved' ? 'queued' : done.status,
    result: done.result ?? undefined,
    error: done.error ?? undefined,
    refunded: done.status === 'failed' || done.status === 'canceled',
    balance: await freshBalance(account, deps),
  };
}

export async function cancel(id: string, account: Account, deps: Deps) {
  const g = await deps.db.getGeneration(id, account.license_key);
  if (!g) throw new CloudError('not_found', 'This generation was not found', 404);
  let refunded = false;
  if (g.status === 'running') {
    const fal = falClient(need(deps, 'FAL_API_KEY', 'Generation'), deps.fetch);
    if (await fal.cancel(g.cancel_url) === 'canceled') refunded = await deps.db.refund(id, 'canceled', 'Canceled');
  }
  return { refunded, balance: await freshBalance(account, deps) };
}

interface GeminiRequest { feature: string; models: string[]; seconds: number; body: Record<string, any>; tooLong?: string }

/**
 * Asks the first model, and the next one when Google is too busy or too slow. Google uses what is sent
 * to train its models unless the key belongs to a project with active billing, so the key must be a paid one.
 */
async function askGemini({ feature, models, seconds, body, tooLong }: GeminiRequest, deps: Deps): Promise<string> {
  const key = need(deps, 'GEMINI_API_KEY', feature);
  let problem = new CloudError('provider', `${feature} is not available right now`, 502);
  for (const model of models) {
    const thinkingConfig = body.generationConfig.thinkingConfig ?? { thinkingLevel: LEAST_THINKING[model] };
    let status = 0, reply = '';
    try {
      const r = await deps.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ ...body, store: false, generationConfig: { ...body.generationConfig, thinkingConfig } }), // no copy in the logs
        signal: AbortSignal.timeout(seconds * 1000),
      });
      status = r.status;
      reply = await r.text();
    } catch {
      problem = new CloudError('provider', `${feature} took too long. Please try again.`, 504);
      continue;
    }
    if (status !== 200) {
      problem = refused(feature, status, reply.slice(0, 200));
      if (status === 429 || status >= 500) continue;
      throw problem;
    }
    const candidate = JSON.parse(reply).candidates?.[0];
    if (tooLong && candidate?.finishReason === 'MAX_TOKENS') throw new CloudError('too_long', tooLong);
    const answer = (candidate?.content?.parts ?? []).filter((x: any) => !x.thought).map((x: any) => x.text ?? '').join('').trim();
    if (answer) return answer;
    problem = new CloudError('provider', `${feature} returned nothing`, 502);
  }
  throw problem;
}

async function parse(b: Body, a: Account, deps: Deps) {
  const screenplay = b.kind === 'screenplay';
  const system = text(b.system_prompt, 'system_prompt', 24000);
  const user = text(b.text, 'text', screenplay ? 60000 : 4000);
  need(deps, 'GEMINI_API_KEY', 'Cloud script reading');
  await daily(a, screenplay ? 'script' : 'parse', deps);
  const content = await askGemini({
    feature: 'Script reading',
    models: screenplay ? SCRIPT_MODELS : SHOT_MODELS,
    seconds: screenplay ? 55 : 15, // the app waits two minutes for both models together
    body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: screenplay ? 12000 : 2000 },
    },
    tooLong: 'This scene is too long to read in one go. Try a shorter section.',
  }, deps);
  return { content };
}

async function describeMotion(b: Body, a: Account, deps: Deps) {
  const frames = (Array.isArray(b.frames) ? b.frames : []).slice(0, 8).filter((f: unknown) => typeof f === 'string' && f.length < 1_500_000);
  if (!frames.length) throw new CloudError('bad_request', 'No video frames were sent');
  const prompt = text(b.prompt, 'prompt', 6000);
  need(deps, 'GEMINI_API_KEY', 'Video analysis');
  await daily(a, 'describe', deps);
  const description = await askGemini({
    feature: 'Video analysis',
    models: MOTION_MODELS,
    seconds: 100,
    body: {
      contents: [{ parts: [...frames.map((data: string) => ({ inlineData: { mimeType: 'image/jpeg', data } })), { text: prompt }] }],
      // Thinking counts towards this limit, so leave room for the answer.
      generationConfig: { maxOutputTokens: 4096, temperature: 0.2, thinkingConfig: { thinkingLevel: 'medium' } },
    },
  }, deps);
  return { description };
}

async function cloneVoice(b: Body, a: Account, deps: Deps) {
  if (a.tier !== 'studio') throw new CloudError('studio_only', 'Voice cloning needs a Studio plan', 403);
  const key = need(deps, 'CARTESIA_API_KEY', 'Voice cloning');
  const name = text(b.name, 'name', 80);
  const url = assertFalUrl(b.audio_url, 'Voice sample');
  await daily(a, 'clone', deps);
  const bytes = await falClient('', deps.fetch).download(url);
  const form = new FormData();
  form.append('clip', new Blob([bytes as BlobPart], { type: 'audio/wav' }), 'sample.wav');
  form.append('name', name);
  form.append('language', /^[a-z]{2}$/.test(b.language) ? b.language : 'en');
  const r = await deps.fetch('https://api.cartesia.ai/voices/clone', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Cartesia-Version': CARTESIA_VERSION }, body: form,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw refused('Voice cloning', r.status, String(j.message ?? j.error ?? 'no details').slice(0, 200));
  return { voice_id: j.id };
}

async function speak(b: Body, a: Account, deps: Deps) {
  const key = need(deps, 'CARTESIA_API_KEY', 'Cloned voices');
  const voice = text(b.voice_id, 'voice_id', 100);
  const line = text(b.text, 'text', FEATURES.voice.maxUnits * 150);
  const id = await take(a, 'voice', creditCost('voice', line.length / 150), FEATURES.voice.model, deps);
  try {
    const r = await deps.fetch('https://api.cartesia.ai/tts/bytes', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Cartesia-Version': CARTESIA_VERSION, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_id: CARTESIA_MODEL, transcript: line, voice, language: /^[a-z]{2}$/.test(b.language) ? b.language : 'en',
        output_format: { container: 'wav', encoding: 'pcm_s16le', sample_rate: 44100 },
      }),
    });
    if (!r.ok) throw refused('The voice service', r.status, (await r.text()).slice(0, 200));
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length < 1024) throw new CloudError('provider', 'The voice service returned an empty file', 502);
    await deps.db.complete(id, {});
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { audio_base64: btoa(bin), balance: await freshBalance(a, deps) };
  } catch (e) {
    await deps.db.refund(id, 'failed', (e as Error).message);
    throw e;
  }
}

async function redeem(b: Body, a: Account, deps: Deps) {
  const code = text(b.code, 'Code', 200);
  const dodo = dodoClient(need(deps, 'DODO_API_KEY', 'Redeeming codes'), deps.env('DODO_API_BASE') || 'https://live.dodopayments.com', deps.fetch);
  const record = await dodo.findKey(code);
  const product = record && productResolver(deps.env)(record.product_id);
  if (!record || record.status !== 'active' || product?.kind !== 'topup') throw new CloudError('bad_code', 'This is not a valid top-up code');
  const { credits } = TOPUPS[product.pack];
  // Same reference as the payment webhook, so one purchase can never be credited twice.
  if (!await deps.db.addTopup(a.license_key, credits, `payment:${record.payment_id ?? record.id}`)) {
    throw new CloudError('already_used', 'These credits were already added to an account');
  }
  return { credits, balance: await freshBalance(a, deps) };
}

/** Routes one request. Throws CloudError for anything the user should be told. */
export async function handleCloud(b: Body, deps: Deps): Promise<Record<string, unknown>> {
  const account = await requireAccount(b.license_key, deps, { force: b.action === 'activate' });
  switch (b.action) {
    case 'activate':
    case 'balance': {
      const open = await deps.db.openGenerations(account.license_key, new Date(deps.now() - 10 * 60 * 1000).toISOString());
      for (const g of open) {
        if (g.status === 'reserved') await deps.db.refund(g.id, 'failed', 'The job was never started');
        // Settles the job, which returns the credits if it failed.
        else await status(g.id, account, deps).catch((e) => console.warn('[open job]', (e as Error).message));
      }
      return { balance: open.length ? await freshBalance(account, deps) : balanceOf(account) };
    }
    case 'upload_url': {
      if (!UPLOAD_TYPES.has(b.content_type)) throw new CloudError('bad_request', 'This file type is not supported');
      const fal = falClient(need(deps, 'FAL_API_KEY', 'Uploading'), deps.fetch);
      await daily(account, 'upload', deps);
      const name = String(b.file_name ?? 'file').replace(/[^\w.-]/g, '_').slice(-80);
      const { upload_url, file_url } = await fal.createUpload(b.content_type, name);
      return { upload_url, file_url };
    }
    case 'submit': return await submit(b.feature, b.params, account, deps);
    case 'status': return await status(text(b.generation_id, 'generation_id', 64), account, deps);
    case 'cancel': return await cancel(text(b.generation_id, 'generation_id', 64), account, deps);
    case 'parse': return await parse(b, account, deps);
    case 'describe_motion': return await describeMotion(b, account, deps);
    case 'clone_voice': return await cloneVoice(b, account, deps);
    case 'speak': return await speak(b, account, deps);
    case 'redeem_topup': return await redeem(b, account, deps);
    default: throw new CloudError('bad_request', 'Unknown action');
  }
}
