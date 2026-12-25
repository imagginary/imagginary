/**
 * Single source of truth for plans, credit costs and top-ups.
 *
 * Imported by the Edge Functions (Deno), by the app UI (webpack) and by the
 * tests (Node), so the number a user sees is always the number they are charged.
 * Keep this file free of imports and of runtime-specific code.
 *
 * Pricing rule: no action may cost us more than MAX_USD_PER_CREDIT per credit.
 * `npm run credits` prints the margin table; tests fail if the rule is broken.
 */

export type PaidTier = 'pro' | 'studio';

export const MAX_USD_PER_CREDIT = 0.01;

export interface Plan {
  monthlyCredits: number;
  loraRuns: number;
  monthlyUsd: number;
  annualUsd: number;
}

export const PLANS: Record<PaidTier, Plan> = {
  pro:    { monthlyCredits: 1400, loraRuns: 0, monthlyUsd: 19, annualUsd: 190 },
  studio: { monthlyCredits: 6000, loraRuns: 5, monthlyUsd: 79, annualUsd: 790 },
};

/** Unused monthly credits roll over; the balance is capped at this many months. */
export const ROLLOVER_MONTHS = 2;

export type TopupPack = 'starter' | 'standard' | 'power';

export const TOPUPS: Record<TopupPack, { credits: number; usd: number }> = {
  starter:  { credits: 320,  usd: 3.99 },
  standard: { credits: 880,  usd: 9.99 },
  power:    { credits: 2000, usd: 21.99 },
};

export type Feature =
  | 'panel'
  | 'character_panel'
  | 'best_panel'
  | 'inpaint'
  | 'pose'
  | 'motion'
  | 'motion_premium'
  | 'motion_transfer'
  | 'lipsync'
  | 'voice'
  | 'lora';

export interface FeaturePrice {
  label: string;
  /** Provider model that runs the feature. */
  model: string;
  /** Credits per unit. */
  credits: number;
  /** What one unit is. */
  unit: 'image' | 'clip' | 'second' | '150 characters' | 'training run';
  /** What one unit costs us, in USD (checked 2026-12-23). */
  usd: number;
  /** Smallest number of units charged. */
  minUnits: number;
  /** Largest number of units accepted. */
  maxUnits: number;
}

export const FEATURES: Record<Feature, FeaturePrice> = {
  panel:           { label: 'Panel',                 model: 'meta/muse-image-2',                           credits: 1,   unit: 'image',          usd: 0.01,   minUnits: 1, maxUnits: 1 },
  character_panel: { label: 'Panel with characters', model: 'meta/muse-image-2/edit',                      credits: 1,   unit: 'image',          usd: 0.01,   minUnits: 1, maxUnits: 1 },
  // Measured: $0.0101 (16:9) to $0.0176 (square) for the picture, about $0.003 for its words, and $0.0046 for each of the
  // four pictures it can be shown. That is only true in the shape that src/services/smallCopy.ts gives them.
  best_panel:      { label: 'Panel in best quality', model: 'openai/gpt-image-2.5/sunburst/edit',          credits: 4,   unit: 'image',          usd: 0.04,   minUnits: 1, maxUnits: 1 },
  inpaint:         { label: 'Edit region',           model: 'blackforestlabs/flux-3.1/fast/edit-image',    credits: 2,   unit: 'image',          usd: 0.015,  minUnits: 1, maxUnits: 1 },
  pose:            { label: 'Pose',                  model: 'blackforestlabs/flux-3.1/fast/edit-image',    credits: 2,   unit: 'image',          usd: 0.015,  minUnits: 1, maxUnits: 1 },
  // Clips can run up to 0.7 s longer than the 5 s we ask for, at $0.04 per second.
  motion:          { label: 'Motion clip',           model: 'minimax/h3-max-turbo/image-to-video',         credits: 23,  unit: 'clip',           usd: 0.228,  minUnits: 1, maxUnits: 1 },
  motion_premium:  { label: 'Premium motion clip',   model: 'meta/muse-video-2/image-to-video',            credits: 40,  unit: 'clip',           usd: 0.40,   minUnits: 1, maxUnits: 1 },
  motion_transfer: { label: 'Video transfer',        model: 'fal-ai/kling-video/v2.6/standard/motion-control', credits: 7, unit: 'second',       usd: 0.07,   minUnits: 3, maxUnits: 10 },
  lipsync:         { label: 'Lip sync',              model: 'fal-ai/kling-video/ai-avatar/v2/standard',    credits: 6,   unit: 'second',         usd: 0.0562, minUnits: 2, maxUnits: 60 },
  voice:           { label: 'Cloned voice',          model: 'cartesia/sonic-3.6',                          credits: 1,   unit: '150 characters', usd: 0.0075, minUnits: 1, maxUnits: 20 },
  lora:            { label: 'Style training',        model: 'fal-ai/krea-2-trainer',                       credits: 250, unit: 'training run',   usd: 2.40,   minUnits: 1, maxUnits: 1 },
};

/** Model used for panels in a style the user trained: $0.01 per megapixel, so one megapixel at most. Same credit price as a panel. */
export const STYLE_PANEL_MODEL = 'fal-ai/krea-2/turbo/lora';

/** Draws a panel in best quality when there is no picture to show it. Same price. */
export const BEST_PANEL_MODEL = 'openai/gpt-image-2.5/sunburst/text-to-image';

/** Characters whose reference picture is sent along. The price does not depend on it. */
export const MAX_REFERENCES = 5;
/** Best quality charges for every picture it is shown. */
export const BEST_REFERENCES = 4;

/** Credits for `units` of a feature. Units are rounded up and clamped to the minimum. */
export function creditCost(feature: Feature, units = 1): number {
  const f = FEATURES[feature];
  return Math.max(f.minUnits, Math.ceil(units - 1e-6)) * f.credits;
}

const MEGAPIXEL = 1_000_000;

/** Same shape as requested, at one megapixel or, with `allowLarge`, up to two. */
export function cloudSize(width: unknown, height: unknown, allowLarge: boolean): { width: number; height: number } {
  const w = Number(width) || 768;
  const h = Number(height) || 432;
  const ratio = Math.min(4, Math.max(0.25, w / h));
  const area = allowLarge && w * h > MEGAPIXEL ? Math.min(w * h, 2 * MEGAPIXEL) : 1280 * 720;
  const step = (n: number) => Math.max(256, Math.floor(n / 16 + 1e-6) * 16);
  return { width: step(Math.sqrt(area * ratio)), height: step(Math.sqrt(area / ratio)) };
}

/** Same shape at two megapixels, which costs no more than one with the model for best quality. */
export function bestSize(width: unknown, height: unknown): { width: number; height: number } {
  return cloudSize((Number(width) || 768) * 4, (Number(height) || 432) * 4, true);
}

/**
 * Not offered for now: the app shows no voice cloning and no plan promises it. The code and its tests stay.
 * To offer it again, set this to true and give the server a CARTESIA_API_KEY from a paid Cartesia plan.
 */
export const VOICE_CLONING: boolean = false;

/** Free, included with a plan, but limited per day so one key cannot run up a bill. */
export const DAILY_LIMITS = {
  /** Single shots, about $0.0015 each. */
  parse: 400,
  /** Whole scripts, about $0.02 each and up to $0.12 for the longest. */
  script: 40,
  describe: 60,
  upload: 600,
  clone: 10,
} as const;

export type DailyKind = keyof typeof DAILY_LIMITS;

/** Dodo product IDs known at build time. More can be added through function secrets. */
export const PLAN_PRODUCTS: Record<PaidTier, string[]> = {
  pro:    ['pdt_0NfSlPakjsXHejKSZgxND'],
  studio: ['pdt_0NfSlpx2ktThlKQivLq6X'],
};

/** Payment fees: 4% + $0.40, +0.5% for subscriptions, +1.5% for international cards. */
export function netUsd(gross: number, opts: { subscription: boolean; international: boolean }): number {
  const pct = 0.04 + (opts.subscription ? 0.005 : 0) + (opts.international ? 0.015 : 0);
  return gross * (1 - pct) - 0.4;
}
