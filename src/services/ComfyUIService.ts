import { StructuredPrompt, StyleProfile } from '../types';
import { AspectRatio } from '../data/AspectRatios';
import { characterLibraryService } from './CharacterLibraryService';
import { settingsService } from './SettingsService';
import { telemetryService } from './TelemetryService';
import { licenseService, creditCost } from './LicenseService';
import { CloudFeatureError, runCloudMedia, isCanceled } from './CloudService';
import { askForLocal } from './localQuestion';
import type { ProgressFn } from './CloudService';
import { BEST_REFERENCES, MAX_REFERENCES } from '../../supabase/functions/_shared/pricing';
import type { EarlierPanel } from './sameScene';
import { getComfyUIUrl } from '../config/services';
import { keepOutside, markRegion } from './regionEdit';
import { toGrey, wantsGrey } from './blackAndWhite';
import { shotText } from './shotText';
import { smallCopy } from './smallCopy';
import type { OwnSettings } from './shotText';

// In packaged Electron the renderer runs from file:// (null origin) and ComfyUI rejects
// those requests with 403. The main process runs a transparent local HTTP proxy that
// injects the correct Origin header. We look up the current proxy port on every call
// (no caching) because the OS-assigned port can change if the main process restarts
// without a renderer reload (common in dev with hot-reload). The IPC call is a cheap
// synchronous store lookup in the main process, so the overhead is negligible.
async function getComfyBaseUrl(): Promise<string> {
  if (window.electronAPI?.getComfyUIProxyPort) {
    try {
      const port = await window.electronAPI!.getComfyUIProxyPort();
      if (port) return `http://127.0.0.1:${port}`;
    } catch { /* fall through to direct URL */ }
  }
  // Direct dev-mode / custom URL — read from settings
  return getComfyUIUrl();
}

const STYLE_SUFFIX_BW =
  'storyboard art, ink sketch, black and white, cinematic composition, professional storyboard, bold lines, high contrast, film storyboard panel';

const STYLE_SUFFIX_COLOR =
  'cinematic color grading, professional storyboard art, highly detailed, cinematic composition, film storyboard panel';

const COLOR_KEYWORDS = /\b(neon|vibrant|golden|orange|blue|purple|pink|colorful|colour|color|warm tones|cool tones|warm light|cool light|teal|amber|red|green|yellow|cyan|magenta)\b/i;
// Action/violence keywords — additionalDetails containing these get boosted weight in the prompt
const ACTION_KEYWORDS = /stab|knife|gun|shoot|fight|punch|blood|attack|chase|struggle|weapon|kill|murder|strangle|explosion|wound|threat/i;

// SDXL model detection — used for resolution, sampler, and CFG settings
const SDXL_MODEL = /realvisxl|xl|sdxl/i;

/** What the picture must not look like. A style of film stills needs the opposite of a drawn one. */
function getNegativePrompt(checkpoint: string, styleWords = ''): string {
  if (/realvisxl|absolutereality/i.test(checkpoint) || /\bfilm still\b/i.test(styleWords)) {
    return 'blurry, low quality, watermark, deformed, extra limbs, text, cartoon, anime, painting';
  }
  return 'blurry, low quality, watermark, deformed, extra limbs, text, photorealistic, 3d render';
}

const CHARACTER_NEGATIVE_PROMPT =
  'background, environment, scenery, multiple characters, side view, back view, occluded, cropped, partial, blurry, low quality, watermark, text';

// ── Inpainting tuning — adjust here if quality needs improvement ──────────────
const INPAINT_STEPS = 28;           // Higher than panel gen for better blending
const INPAINT_DENOISE = 0.95;       // Redraws the region, but keeps its light and colours as a guide
const INPAINT_MASK_GROW = 8;        // Pixels to expand mask for softer edges
const INPAINT_NEGATIVE_SUFFIX =
  ', seam, border, edge artifact, blurry transition, mismatched lighting, inconsistent style';

function getStyleSuffix(prompt: StructuredPrompt): string {
  const searchText = [
    prompt.subject,
    prompt.background,
    prompt.mood,
    prompt.lighting,
    prompt.additionalDetails ?? '',
  ].join(' ');

  return COLOR_KEYWORDS.test(searchText) ? STYLE_SUFFIX_COLOR : STYLE_SUFFIX_BW;
}

export type MotionEngine = 'standard' | 'premium' | 'veo';

export interface ComfyUIStatus {
  connected: boolean;
  availableModels: string[];
  queueSize: number;
}

interface PromptResponse {
  prompt_id: string;
  number: number;
}

interface HistoryOutputFile {
  filename: string;
  subfolder: string;
  type: string;
}

interface HistoryEntry {
  outputs: Record<string, {
    images?: HistoryOutputFile[];
    gifs?: HistoryOutputFile[];   // VHS_VideoCombine uses this key
  }>;
  status: { completed: boolean; status_str: string; messages?: [string, { exception_message?: string; node_type?: string }][] };
}

export class ComfyUIService {
  private defaultCheckpoint: string | null = null;
  private loraCache: string[] | null = null;

  /** Call after installing a new LoRA so the next generation re-queries ComfyUI's model list. */
  invalidateLoraCache(): void {
    this.loraCache = null;
  }
  private clientId: string;

  constructor() {
    this.clientId = `imagginary-${Math.random().toString(36).slice(2, 10)}`;
  }

  async checkConnection(): Promise<ComfyUIStatus> {
    // In packaged Electron, renderer fetch() is blocked by CSP from file:// origin.
    // Delegate the liveness check to the main process IPC handler.
    if (window.electronAPI?.checkComfyUI) {
      try {
        const result = await window.electronAPI!.checkComfyUI();
        if (!result.connected) return { connected: false, availableModels: [], queueSize: 0 };
        const models = await this.getAvailableCheckpoints();
        return { connected: true, availableModels: models, queueSize: 0 };
      } catch {
        return { connected: false, availableModels: [], queueSize: 0 };
      }
    }

    // Fallback: direct fetch for browser dev mode (no Electron)
    try {
      const res = await fetch(`${await getComfyBaseUrl()}/system_stats`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return { connected: false, availableModels: [], queueSize: 0 };
      const models = await this.getAvailableCheckpoints();
      return { connected: true, availableModels: models, queueSize: 0 };
    } catch {
      return { connected: false, availableModels: [], queueSize: 0 };
    }
  }

  async getAvailableCheckpoints(): Promise<string[]> {
    try {
      const response = await fetch(`${await getComfyBaseUrl()}/object_info/CheckpointLoaderSimple`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return [];

      const data = await response.json() as {
        CheckpointLoaderSimple?: {
          input?: { required?: { ckpt_name?: [string[]] } };
        };
      };
      const checkpoints = data.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] ?? [];

      if (checkpoints.length > 0) {
        const settings = settingsService.get();
        const userChoice = settings.activeCheckpoint
          ? checkpoints.find((c) => c === settings.activeCheckpoint) ?? null
          : null;
        // Re-evaluate whenever user has a preference, otherwise cache after first pick
        if (!this.defaultCheckpoint || userChoice) {
          const preferred =
            userChoice ??
            (licenseService.isPro() ? checkpoints.find((c) => /realvisxl/i.test(c)) : undefined) ??
            (licenseService.isPro() ? checkpoints.find((c) => /absolutereality/i.test(c)) : undefined) ??
            checkpoints.find((c) => /dreamshaper/i.test(c)) ??
            checkpoints.find((c) => /v1-5|stable-diffusion|sd15|realism|artistic/i.test(c));
          this.defaultCheckpoint = preferred ?? checkpoints[0];
        }
      }

      return checkpoints;
    } catch {
      return [];
    }
  }

  async getAvailableLoras(): Promise<string[]> {
    if (this.loraCache) return this.loraCache;
    try {
      const res = await fetch(`${await getComfyBaseUrl()}/object_info/LoraLoader`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) { this.loraCache = []; return []; }
      const data = await res.json() as {
        LoraLoader?: { input?: { required?: { lora_name?: [string[]] } } };
      };
      this.loraCache = data.LoraLoader?.input?.required?.lora_name?.[0] ?? [];
      return this.loraCache;
    } catch {
      this.loraCache = [];
      return [];
    }
  }

  /** Resolve a vault loraName (no extension) to the actual filename in ComfyUI.
   *  Returns null and logs a warning if the LoRA isn't installed — never throws. */
  private async resolveLoraName(loraName: string): Promise<string | null> {
    const loras = await this.getAvailableLoras();
    if (loras.includes(loraName)) return loraName;
    const match = loras.find((l) => {
      const base = l.replace(/\.[^.]+$/, ''); // strip extension
      return base === loraName || base.toLowerCase() === loraName.toLowerCase();
    });
    if (match) return match;
    console.warn(`[StyleVault] LoRA '${loraName}' not found — generating without style LoRA`);
    return null;
  }

  buildWorkflow(
    prompt: StructuredPrompt,
    aspectRatio: AspectRatio,
    characterDescription: string | null = null,
    seedOverride?: number,
    opts?: { promptSuffix?: string; negativePromptSuffix?: string; loraName?: string | null; loraStrength?: number },
    referenceImageFilename: string | null = null,
    hasIPAdapter: boolean = false
  ): object {
    const checkpoint = this.defaultCheckpoint ?? 'v1-5-pruned-emaonly.ckpt';
    const checkpointNode = '1';
    const seed = seedOverride ?? Math.floor(Math.random() * 2 ** 31);
    const positivePrompt = this.buildPositivePrompt(prompt, characterDescription, opts?.promptSuffix);

    // Build negative prompt: base (model-aware) + style-specific terms
    const styleNegative = opts?.negativePromptSuffix ?? '';
    const fullNegative = [getNegativePrompt(checkpoint, opts?.promptSuffix), styleNegative]
      .filter((s) => s.trim().length > 0)
      .join(', ');

    const lora = opts?.loraName ?? null;

    // SDXL detection — adjusts sampler settings and negative prompt
    const isSDXL     = SDXL_MODEL.test(checkpoint);
    const kSteps     = isSDXL ? 25 : 20;
    const kCfg       = isSDXL ? 5  : 7;
    const kSampler   = isSDXL ? 'dpmpp_2m' : 'euler';
    const kScheduler = isSDXL ? 'karras'   : 'normal';

    // When a LoRA is active: insert node '8' (LoraLoader) between checkpoint and text/sampler.
    // Node '2'/'3' CLIP references and node '5' model reference are redirected through the LoRA.
    const clipSource  = lora ? ['8', 1] : [checkpointNode, 1];
    const modelSource = lora ? ['8', 0] : [checkpointNode, 0];

    const workflow: Record<string, object> = {
      '1': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: checkpoint },
      },
      ...(lora ? {
        '8': {
          class_type: 'LoraLoader',
          inputs: {
            lora_name: lora,
            strength_model: opts?.loraStrength ?? 1.0,
            strength_clip: opts?.loraStrength ?? 1.0,
            model: [checkpointNode, 0],
            clip: [checkpointNode, 1],
          },
        },
      } : {}),
      '2': {
        class_type: 'CLIPTextEncode',
        inputs: { text: positivePrompt, clip: clipSource },
      },
      '3': {
        class_type: 'CLIPTextEncode',
        inputs: { text: fullNegative, clip: clipSource },
      },
      '4': {
        // Dimensions from AspectRatios.ts — all values guaranteed divisible by 8 (VAE tile factor).
        class_type: 'EmptyLatentImage',
        inputs: { width: aspectRatio.width, height: aspectRatio.height, batch_size: 1 },
      },
      '5': {
        class_type: 'KSampler',
        inputs: {
          seed,
          steps: kSteps,
          cfg: kCfg,
          sampler_name: kSampler,
          scheduler: kScheduler,
          denoise: 1.0,
          add_noise: 'enable',
          model: modelSource,
          positive: ['2', 0],
          negative: ['3', 0],
          latent_image: ['4', 0],
        },
      },
      '6': {
        class_type: 'VAEDecode',
        inputs: { samples: ['5', 0], vae: [checkpointNode, 2] },
      },
      '7': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: 'imagginary_panel', images: ['6', 0] },
      },
    };

    // Phase 9 — IPAdapter character reference (graceful fallback if node not installed)
    if (hasIPAdapter && referenceImageFilename) {
      workflow['10'] = {
        class_type: 'IPAdapterUnifiedLoader',
        inputs: {
          model: modelSource,
          preset: 'PLUS (high strength)',
        },
      };
      workflow['11'] = {
        class_type: 'IPAdapterAdvanced',
        inputs: {
          model: ['10', 0],
          ipadapter: ['10', 1],
          image: ['12', 0],
          weight: 0.6,
          weight_type: 'linear',
          combine_embeds: 'concat',
          start_at: 0.0,
          end_at: 0.9,
          embeds_scaling: 'V only',
        },
      };
      workflow['12'] = {
        class_type: 'LoadImage',
        inputs: { image: referenceImageFilename },
      };
      // Re-route KSampler to use IPAdapter output instead of raw model
      (workflow['5'] as { inputs: Record<string, unknown> }).inputs.model = ['11', 0];
    }

    return workflow;
  }

  /** Workflow for clean character portrait — square, white bg, front-facing */
  buildCharacterWorkflow(description: string, seedOverride?: number): object {
    const checkpoint = this.defaultCheckpoint ?? 'v1-5-pruned-emaonly.ckpt';
    const seed = seedOverride ?? Math.floor(Math.random() * 2 ** 31);
    const isSDXL     = SDXL_MODEL.test(checkpoint);
    const kSteps     = isSDXL ? 25 : 20;
    const kCfg       = isSDXL ? 5  : 7;
    const kSampler   = isSDXL ? 'dpmpp_2m' : 'euler';
    const kScheduler = isSDXL ? 'karras'   : 'normal';
    const imgSize    = isSDXL ? 1024 : 512;

    const positive = `(${description}:1.4), full body portrait, front facing, ` +
      `neutral white background, character reference sheet, clear flat lighting, ` +
      `no background shadows, storyboard character design, clean linework`;

    return {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: positive, clip: ['1', 1] } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: CHARACTER_NEGATIVE_PROMPT, clip: ['1', 1] } },
      '4': { class_type: 'EmptyLatentImage', inputs: { width: imgSize, height: imgSize, batch_size: 1 } },
      '5': {
        class_type: 'KSampler',
        inputs: {
          seed, steps: kSteps, cfg: kCfg,
          sampler_name: kSampler, scheduler: kScheduler, denoise: 1.0,
          model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
        },
      },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'imagginary_char', images: ['6', 0] } },
    };
  }

  buildPositivePrompt(
    prompt: StructuredPrompt,
    characterDescription: string | null = null,
    stylePromptSuffix?: string
  ): string {
    // Use vault-supplied suffix when available; fall back to keyword-detection heuristic
    const styleSuffix = stylePromptSuffix ?? getStyleSuffix(prompt);

    // additionalDetails — boost weight when it contains action or violence keywords
    const detailsEntry = prompt.additionalDetails
      ? ACTION_KEYWORDS.test(prompt.additionalDetails)
        ? `(${prompt.additionalDetails}:1.2)`
        : prompt.additionalDetails
      : null;

    const rest = [
      prompt.shotType,
      detailsEntry,
      prompt.background,
      /light(ing|s)?$/i.test(prompt.lighting) ? prompt.lighting : `${prompt.lighting} lighting`,
      /angle|view|overhead|level/i.test(prompt.angle) ? prompt.angle : `${prompt.angle} angle`,
      prompt.mood,
      prompt.timeOfDay !== 'day' ? prompt.timeOfDay : null,
      styleSuffix,
    ].filter(Boolean).join(', ');

    // When a character is selected, prepend their description with strong weighting
    // so the model anchors appearance through the prompt rather than IPAdapter.
    if (characterDescription) {
      return `(solo, ${characterDescription}:1.2), (${prompt.subject}:1.4), ${rest}`;
    }

    // Subject gets strong weighting so the model prioritises it over background
    return `(${prompt.subject}:1.4), ${rest}`;
  }

  /** True when a local engine is running, so a failed cloud job can fall back to it. */
  private async isLocalReady(): Promise<boolean> {
    return (await this.checkConnection()).availableModels.length > 0;
  }

  /**
   * Runs `cloud` for Pro and Studio. When the cloud job fails and a local engine is running, the user
   * decides whether to draw with that: it looks different and has no content filter. Otherwise they see why.
   */
  private async cloudOrLocal(cost: number, cloud: () => Promise<string>, local: () => Promise<string>, onProgress?: ProgressFn): Promise<string> {
    if (!licenseService.isPro()) return local();
    // Bought or renewed credits may not have arrived here yet, so ask before saying no.
    if (!licenseService.hasCredits(cost)) await licenseService.refreshCredits();
    let reason = `You need ${cost} credit${cost === 1 ? '' : 's'} for this and have ${licenseService.getRemainingCredits()}.`;
    if (licenseService.hasCredits(cost)) {
      try {
        return await cloud();
      } catch (err) {
        if (isCanceled(err)) throw err;
        reason = err instanceof Error ? err.message : 'The cloud job failed.';
      }
    }
    console.warn('[cloud] not drawn:', reason);
    if (!(await this.isLocalReady())) throw new Error(reason);
    onProgress?.(5, 'Waiting for your answer…');
    if (!(await askForLocal(reason))) throw new Error(reason);
    onProgress?.(5, 'Drawing on this computer…');
    return local();
  }

  /**
   * `shot` is what the user wrote and set, for the cloud. `prompt` is the app's reading of it, for the local engine.
   * `best` asks for the stronger model. The local engine never stands in for it: its drawing is not what was asked for.
   */
  async generateImage(
    shot: { description: string; own?: OwnSettings; notes?: string },
    prompt: StructuredPrompt,
    aspectRatio: AspectRatio,
    onProgress?: ProgressFn,
    characterIds: string[] = [],
    style?: StyleProfile,
    shotAngle: string = '',
    earlier: EarlierPanel[] = [],
    best = false
  ): Promise<string> {
    const { width, height } = aspectRatio;
    const characters = characterIds.map((id) => characterLibraryService.get(id)).filter((c): c is NonNullable<typeof c> => !!c);
    const pictured = characters
      .map((c) => ({ id: c.id, picture: characterLibraryService.getBestAngleReference(c.id, shotAngle) }))
      .filter((r): r is { id: string; picture: string } => !!r.picture)
      .slice(0, MAX_REFERENCES);
    const references = pictured.map((r) => r.picture);

    // A trained style needs its own model, which cannot also take reference pictures. The scene is then
    // drawn in that style first, and the characters in it are redrawn from their pictures.
    const scene = style?.loraUrl ? [] : earlier.slice(0, MAX_REFERENCES - references.length);
    const withReferences = references.length + scene.length > 0;
    const twoSteps = withReferences && !!style?.loraUrl;
    const describe = (firstImage: number) => characters.map((c) => {
      const at = pictured.findIndex((r) => r.id === c.id);
      return `${c.name}${firstImage && at >= 0 ? ` (image ${firstImage + at})` : ''}: ${c.description}`;
    }).join('; ');
    const styleWords = style?.promptSuffix ?? getStyleSuffix(prompt);
    const text = shotText({ ...shot, characters: describe(withReferences && !twoSteps ? 1 : 0), style: styleWords });
    const inStyle = async (image: string) => (wantsGrey(styleWords) ? toGrey(image) : image);
    const finished = (image: string) => {
      telemetryService.track('panel_generated_cloud', { characters: references.length > 0 });
      onProgress?.(100, 'Done');
      return inStyle(image);
    };

    if (best) {
      if (style?.loraUrl) throw new Error('Best quality is not available in a style you trained yourself.');
      onProgress?.(5, 'Drawing in best quality…');
      const people = references.slice(0, BEST_REFERENCES);
      const [small, before] = await Promise.all([
        Promise.all(people.map(smallCopy)),
        Promise.all(scene.slice(0, BEST_REFERENCES - people.length).map(async (e) => ({ ...e, image: await smallCopy(e.image) }))),
      ]);
      return finished(await runCloudMedia('cloud-best-panel', (api) => api.cloudBestPanel({ prompt: text, width, height, references: small, earlier: before }), onProgress));
    }

    const cost = (withReferences ? creditCost('character_panel') : 0) + (withReferences && !twoSteps ? 0 : creditCost('panel'));

    return this.cloudOrLocal(cost, async () => {
      onProgress?.(5, 'Drawing in the cloud…');
      let image = withReferences && !twoSteps
        ? await runCloudMedia('cloud-character-panel', (api) => api.cloudCharacterPanel({ prompt: text, width, height, references, earlier: scene }), onProgress)
        : await runCloudMedia('cloud-panel', (api) => api.cloudPanel({ prompt: text, width, height, loraUrl: style?.loraUrl, loraScale: style?.loraStrength }), onProgress);
      if (twoSteps) {
        const scene = image;
        const who = shotText({ ...shot, characters: describe(2) });
        try {
          image = await runCloudMedia('cloud-character-panel', (api) => api.cloudCharacterPanel({ prompt: who, width, height, references, scene }), (_, message) => onProgress?.(95, `Matching the characters: ${message}`));
        } catch (err) {
          if (isCanceled(err)) throw err;
          console.warn('[cloud] the characters could not be matched, keeping the first drawing:', err);
        }
      }
      return finished(image);
    }, async () => inStyle(await this.generateImageLocal(prompt, aspectRatio, onProgress, characterIds, style, shotAngle)), onProgress);
  }

  private async generateImageLocal(
    prompt: StructuredPrompt,
    aspectRatio: AspectRatio,
    onProgress?: (progress: number, message: string) => void,
    characterIds: string[] = [],
    style?: StyleProfile,
    shotAngle: string = ''
  ): Promise<string> {
    if (style?.isCustom && style?.trainingStatus !== 'complete') {
      throw new Error(`Style "${style.name}" is still training. Please wait for training to complete before generating.`);
    }

    // Custom style trained on another machine — the LoRA file won't be in ComfyUI here
    if (style?.isCustom && style?.trainingStatus === 'complete' && style?.loraName) {
      const available = await this.getAvailableLoras();
      const loraPresent = available.some((l) => {
        const base = l.replace(/\.[^.]+$/, '');
        return base === style.loraName || base.toLowerCase() === style.loraName!.toLowerCase();
      });
      if (!loraPresent) {
        throw new Error(
          `The trained style "${style.name}" is drawn in the cloud and can't run on the local engine. ` +
          'Check your credits and connection, or pick another style for this panel.'
        );
      }
    }

    if (!this.defaultCheckpoint) {
      await this.getAvailableCheckpoints();
    }

    // Resolve character descriptions for prompt injection (all characters combined)
    let characterDescription: string | null = null;
    if (characterIds.length > 0) {
      const descriptions = characterIds
        .map(id => characterLibraryService.get(id)?.description)
        .filter(Boolean) as string[];
      if (descriptions.length > 0) characterDescription = descriptions.join(', ');
    }

    // Phase 9 — IPAdapter reference image selection
    // Pick the best angle reference from the first character that has multiview data.
    // Upload it to ComfyUI input so it's available if IPAdapter nodes are present.
    let referenceImageFilename: string | null = null;

    if (characterIds.length > 0) {
      for (const charId of characterIds) {
        const ref = characterLibraryService.getBestAngleReference(charId, shotAngle);
        if (ref) {
          try {
            const base64 = ref.replace(/^data:image\/[^;]+;base64,/, '');
            const filename = `ipadapter_ref_${charId}_${Date.now()}.png`;
            await this.uploadImageToComfyUI(base64, filename);
            referenceImageFilename = filename;
            onProgress?.(5, 'Reference image loaded…');
          } catch {
            // Non-fatal — fall back to prompt-only generation
          }
          break;
        }
      }
    }

    // Only wire IPAdapter if the node is installed in this user's ComfyUI
    const hasIPAdapter = referenceImageFilename
      ? await this.isNodeAvailable('IPAdapterUnifiedLoader')
      : false;

    if (referenceImageFilename && !hasIPAdapter) {
      console.log('[IPAdapter] Node not available — using prompt-only generation');
    }

    // Resolve LoRA filename — silently skips if not installed (expected for Pro placeholders)
    let resolvedLora: string | null = null;
    if (style?.loraName) {
      resolvedLora = await this.resolveLoraName(style.loraName);
    }

    const workflow = this.buildWorkflow(prompt, aspectRatio, characterDescription, undefined, {
      promptSuffix:         style?.promptSuffix,
      negativePromptSuffix: style?.negativePrompt,
      loraName:             resolvedLora,
      loraStrength:         style?.loraStrength,
    }, referenceImageFilename, hasIPAdapter);

    onProgress?.(5, 'Sending prompt to ComfyUI...');

    const promptId = await this.queueWorkflow(workflow);
    onProgress?.(10, 'Queued — waiting for generation...');
    return this.pollForCompletion(promptId, onProgress);
  }


  /** Generate a clean front-facing character portrait for the identity system */
  async generateCharacterReference(description: string, onProgress?: ProgressFn): Promise<string> {
    return this.cloudOrLocal(creditCost('panel'), async () => {
      onProgress?.(5, 'Drawing the portrait in the cloud…');
      const prompt = `Full-body reference drawing of one film character: ${description}. A believable face and natural proportions that show the stated age, like a film concept artist's drawing, not anime or manga. Facing the camera, standing relaxed, plain white background, even flat lighting, clean ink linework, one person only`;
      return runCloudMedia('cloud-panel', (api) => api.cloudPanel({ prompt, width: 896, height: 1024 }), onProgress);
    }, async () => {
      if (!this.defaultCheckpoint) await this.getAvailableCheckpoints();
      onProgress?.(5, 'Generating character reference...');
      return this.runImageWorkflow(this.buildCharacterWorkflow(description), onProgress);
    }, onProgress);
  }

  /** Sends a workflow to ComfyUI and waits for its picture. Throws ComfyUI's own reason if it refuses. */
  async runImageWorkflow(workflow: object, onProgress?: ProgressFn): Promise<string> {
    return this.pollForCompletion(await this.queueWorkflow(workflow), onProgress);
  }

  private async queueWorkflow(workflow: object): Promise<string> {
    const res = await fetch(`${await getComfyBaseUrl()}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: this.clientId }),
    });
    if (res.ok) return (await res.json() as PromptResponse).prompt_id;

    const body = await res.json().catch(() => null) as { error?: { message?: string }; node_errors?: Record<string, { errors?: { message: string; details?: string }[] }> } | null;
    console.error('[ComfyUI] workflow refused:', res.status, JSON.stringify(body));
    const detail = Object.values(body?.node_errors ?? {}).flatMap((n) => n.errors ?? []).map((e) => [e.message, e.details].filter(Boolean).join(': '))[0];
    throw new Error(`ComfyUI could not start this job: ${detail ?? body?.error?.message ?? `error ${res.status}`}`);
  }

  /** The best installed SD 1.5 model, which the pose ControlNet needs. */
  async getSd15Checkpoint(): Promise<string | null> {
    const all = (await this.getAvailableCheckpoints()).filter((c) => !SDXL_MODEL.test(c));
    return all.find((c) => /dreamshaper/i.test(c)) ?? all[0] ?? null;
  }

  async uploadImageToComfyUI(base64Data: string, filename: string): Promise<string> {
    const base64 = base64Data.replace(/^data:image\/[^;]+;base64,/, '');
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/png' });

    const formData = new FormData();
    formData.append('image', blob, filename);
    formData.append('overwrite', 'true');

    const res = await fetch(`${await getComfyBaseUrl()}/upload/image`, {
      method: 'POST',
      body: formData,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '(unreadable)');
      console.error('[ComfyUI] uploadImageToComfyUI failed:', res.status, body);
      throw new Error(`Could not process image (${res.status}): ${body}`);
    }
    const data = await res.json() as { name: string };
    return data.name;
  }

  buildInpaintWorkflow(
    imageName: string,
    maskName: string,
    editDescription: string,
    characterDescription: string | null = null,
    styleSuffix = '',
    seedOverride?: number
  ): object {
    const checkpoint = this.defaultCheckpoint ?? 'v1-5-pruned-emaonly.ckpt';
    const seed = seedOverride ?? Math.floor(Math.random() * 2 ** 31);
    const isSDXL     = SDXL_MODEL.test(checkpoint);
    const kCfg       = isSDXL ? 5  : 7;
    const kSampler   = isSDXL ? 'dpmpp_2m' : 'euler';
    const kScheduler = isSDXL ? 'karras'   : 'normal';
    const positive = [
      characterDescription ? `(solo, ${characterDescription}:1.2)` : '',
      `(${editDescription}:1.4)`,
      styleSuffix,
    ].filter(Boolean).join(', ');

    return {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: positive, clip: ['1', 1] } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: getNegativePrompt(checkpoint, styleSuffix) + INPAINT_NEGATIVE_SUFFIX, clip: ['1', 1] } },
      '4': { class_type: 'LoadImage', inputs: { image: imageName } },
      '5': { class_type: 'LoadImage', inputs: { image: maskName } },
      '6': { class_type: 'ImageToMask', inputs: { image: ['5', 0], channel: 'red' } },
      '11': { class_type: 'GrowMask', inputs: { mask: ['6', 0], expand: INPAINT_MASK_GROW, tapered_corners: true } },
      '12': { class_type: 'VAEEncode', inputs: { pixels: ['4', 0], vae: ['1', 2] } },
      '7': { class_type: 'SetLatentNoiseMask', inputs: { samples: ['12', 0], mask: ['11', 0] } },
      '8': {
        class_type: 'KSampler',
        inputs: {
          seed,
          steps: INPAINT_STEPS,
          cfg: kCfg,
          sampler_name: kSampler,
          scheduler: kScheduler,
          denoise: INPAINT_DENOISE,
          model: ['1', 0],
          positive: ['2', 0],
          negative: ['3', 0],
          latent_image: ['7', 0],
        },
      },
      '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['1', 2] } },
      // Put the redrawn region back on the original, so nothing outside the mask changes.
      '15': { class_type: 'MaskToImage', inputs: { mask: ['11', 0] } },
      '16': { class_type: 'ImageBlur', inputs: { image: ['15', 0], blur_radius: INPAINT_MASK_GROW, sigma: INPAINT_MASK_GROW / 2 } },
      '13': { class_type: 'ImageToMask', inputs: { image: ['16', 0], channel: 'red' } },
      '14': { class_type: 'ImageCompositeMasked', inputs: { destination: ['4', 0], source: ['9', 0], x: 0, y: 0, resize_source: true, mask: ['13', 0] } },
      '10': { class_type: 'SaveImage', inputs: { filename_prefix: 'imagginary_inpaint', images: ['14', 0] } },
    };
  }

  async inpaintPanel(
    imageData: string,
    maskData: string,
    editDescription: string,
    onProgress?: ProgressFn,
    characterIds: string[] = [],
    style?: StyleProfile
  ): Promise<string> {
    return this.cloudOrLocal(creditCost('inpaint'), async () => {
      const markedData = await markRegion(imageData, maskData);
      const edited = await runCloudMedia('cloud-inpaint', (api) => api.cloudInpaint({ imageData, markedData, prompt: editDescription }), onProgress);
      telemetryService.track('inpaint_cloud');
      return keepOutside(imageData, edited, maskData);
    }, () => this.inpaintLocal(imageData, maskData, editDescription, onProgress, characterIds, style), onProgress);
  }

  private async inpaintLocal(
    imageData: string,
    maskData: string,
    editDescription: string,
    onProgress?: ProgressFn,
    characterIds: string[] = [],
    style?: StyleProfile
  ): Promise<string> {
    if (!this.defaultCheckpoint) await this.getAvailableCheckpoints();
    const characterDescription = characterIds.map((id) => characterLibraryService.get(id)?.description).find(Boolean) ?? null;

    onProgress?.(5, 'Uploading images to ComfyUI...');
    const ts = Date.now();
    const [imageName, maskName] = await Promise.all([
      this.uploadImageToComfyUI(imageData, `imagginary_inpaint_src_${ts}.png`),
      this.uploadImageToComfyUI(maskData, `imagginary_inpaint_mask_${ts}.png`),
    ]);

    const workflow = this.buildInpaintWorkflow(imageName, maskName, editDescription, characterDescription, style?.promptSuffix ?? '');
    onProgress?.(10, 'Redrawing the region…');
    return this.runImageWorkflow(workflow, onProgress);
  }


  // ── Motion Layer (Phase 6 — Wan 2.2) ──────────────────────────────────────

  private async isNodeAvailable(nodeType: string): Promise<boolean> {
    try {
      const res = await fetch(`${await getComfyBaseUrl()}/object_info/${nodeType}`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return false;
      // ComfyUI returns HTTP 200 with {} when the node is not installed — check for the key.
      const data = await res.json() as Record<string, unknown>;
      return nodeType in data;
    } catch {
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Phase 6 — The Motion Layer
  // Status: Complete. Tested on NVIDIA RTX 4090 (RunPod).
  // Apple Silicon: requires 64GB+ or PYTORCH_MPS_HIGH_WATERMARK_RATIO=0.0
  // Community users without hardware see upgrade prompt automatically.
  // ─────────────────────────────────────────────────────────────────────────────

  /** Discover installed Wan model files by querying ComfyUI's node schemas. */
  private async discoverWanModels(): Promise<
    | { available: true; warning?: 'low_memory'; diffusionModel: string; vaeModel: string; t5Model: string }
    | { available: false; reason: 'no_compatible_model' }
  > {
    const [diffRes, vaeRes, t5Res] = await Promise.all([
      fetch(`${await getComfyBaseUrl()}/object_info/WanVideoModelLoader`, { signal: AbortSignal.timeout(5000) }),
      fetch(`${await getComfyBaseUrl()}/object_info/WanVideoVAELoader`, { signal: AbortSignal.timeout(5000) }),
      fetch(`${await getComfyBaseUrl()}/object_info/LoadWanVideoT5TextEncoder`, { signal: AbortSignal.timeout(5000) }),
    ]);

    type ObjInfo = Record<string, { input?: { required?: Record<string, [unknown[]]> } }>;
    const [diffData, vaeData, t5Data] = await Promise.all([
      diffRes.json() as Promise<ObjInfo>,
      vaeRes.json() as Promise<ObjInfo>,
      t5Res.json() as Promise<ObjInfo>,
    ]);

    const diffusionModels = (diffData.WanVideoModelLoader?.input?.required?.model?.[0] ?? []) as string[];
    const vaeModels = (vaeData.WanVideoVAELoader?.input?.required?.model_name?.[0] ?? []) as string[];
    const t5Models = (t5Data.LoadWanVideoT5TextEncoder?.input?.required?.model_name?.[0] ?? []) as string[];

    // Prefer smallest viable I2V model — fp8 480P first, then any Wan I2V, then first available
    const diffusionModel =
      diffusionModels.find((m) => /wan.*i2v.*480p.*fp8/i.test(m)) ??
      diffusionModels.find((m) => /wan.*i2v.*fp8/i.test(m)) ??
      diffusionModels.find((m) => /wan2.*i2v/i.test(m)) ??
      diffusionModels[0];

    if (!diffusionModel || vaeModels.length === 0 || t5Models.length === 0) {
      return { available: false, reason: 'no_compatible_model' };
    }

    // Check system RAM — warn if < 48 GB (32 GB Apple Silicon will likely OOM on BF16 models)
    let warning: 'low_memory' | undefined;
    try {
      const statsRes = await fetch(`${await getComfyBaseUrl()}/system_stats`, { signal: AbortSignal.timeout(3000) });
      if (statsRes.ok) {
        const stats = await statsRes.json() as { system?: { ram_total?: number } };
        const ramGB = (stats.system?.ram_total ?? 0) / (1024 ** 3);
        if (ramGB > 0 && ramGB < 48) warning = 'low_memory';
      }
    } catch {
      // Can't determine — don't warn
    }

    return { available: true, warning, diffusionModel, vaeModel: vaeModels[0], t5Model: t5Models[0] };
  }

  /**
   * Check whether a compatible Wan I2V model is installed and ready.
   * Returns quickly — safe to call on every animate button click.
   */
  async checkWanModelAvailability(): Promise<{ available: boolean; warning?: string; reason?: string }> {
    try {
      const nodeAvailable = await this.isNodeAvailable('WanVideoModelLoader');
      if (!nodeAvailable) return { available: false, reason: 'nodes_not_installed' };
      const result = await this.discoverWanModels();
      return result.available
        ? { available: true, warning: result.warning }
        : { available: false, reason: result.reason };
    } catch {
      return { available: false, reason: 'check_failed' };
    }
  }

  /**
   * Build the WanVideoWrapper I2V workflow.
   * Pipeline:
   *   WanVideoModelLoader → WanVideoVAELoader → LoadWanVideoT5TextEncoder
   *   → WanVideoTextEncode → LoadImage (uploaded) → WanVideoImageToVideoEncode
   *   → WanVideoSampler → WanVideoDecode → SaveAnimatedWEBP
   */
  buildAnimaticWorkflow(params: {
    imageName: string;
    motionPrompt: string;
    diffusionModel: string;
    vaeModel: string;
    t5Model: string;
    numFrames?: number;
    seed?: number;
  }): object {
    const {
      imageName,
      motionPrompt,
      diffusionModel,
      vaeModel,
      t5Model,
      numFrames = 25,   // 25 @ 24 fps ≈ 1 s — conservative default for 32GB Apple Silicon
      seed = Math.floor(Math.random() * 999999999),
    } = params;

    return {
      // 1 — load diffusion model
      // Using pre-quantized fp8 model (Wan2_1-I2V-14B-480P_fp8_e4m3fn) — quantization: disabled
      // because the weights are already fp8 on disk. offload_device = load to CPU first,
      // ComfyUI moves layers to MPS per-op.
      '1': {
        class_type: 'WanVideoModelLoader',
        inputs: {
          model: diffusionModel,
          base_precision: 'bf16',
          quantization: 'disabled',
          load_device: 'offload_device',
        },
      },
      // 2 — load VAE
      '2': {
        class_type: 'WanVideoVAELoader',
        inputs: { model_name: vaeModel, precision: 'bf16' },
      },
      // 3 — load T5 text encoder
      '3': {
        class_type: 'LoadWanVideoT5TextEncoder',
        inputs: { model_name: t5Model, precision: 'bf16' },
      },
      // 4 — encode motion prompts
      '4': {
        class_type: 'WanVideoTextEncode',
        inputs: {
          positive_prompt: motionPrompt,
          negative_prompt: 'static, no movement, frozen, blurry motion, artifacts, distorted, worst quality',
          t5: ['3', 0],
        },
      },
      // 5 — load uploaded source image
      '5': {
        class_type: 'LoadImage',
        inputs: { image: imageName },
      },
      // 6 — encode source image for I2V (tiled_vae reduces VAE encoder memory on Apple Silicon)
      '6': {
        class_type: 'WanVideoImageToVideoEncode',
        inputs: {
          width: 768,
          height: 432,
          num_frames: numFrames,
          noise_aug_strength: 0.0,
          start_latent_strength: 1.0,
          end_latent_strength: 1.0,
          force_offload: true,
          vae: ['2', 0],
          start_image: ['5', 0],
          tiled_vae: true,
        },
      },
      // 7 — sample
      // rope_function: 'comfy_chunked' avoids torch.view_as_complex(float64) — MPS only supports float32
      '7': {
        class_type: 'WanVideoSampler',
        inputs: {
          model: ['1', 0],
          image_embeds: ['6', 0],
          text_embeds: ['4', 0],
          steps: 20,
          cfg: 6.0,
          shift: 5.0,
          seed,
          force_offload: true,
          scheduler: 'unipc',
          riflex_freq_index: 0,
          rope_function: 'comfy_chunked',
        },
      },
      // 8 — decode latents to frames
      '8': {
        class_type: 'WanVideoDecode',
        inputs: {
          vae: ['2', 0],
          samples: ['7', 0],
          enable_vae_tiling: true,
          tile_x: 272,
          tile_y: 272,
          tile_stride_x: 144,
          tile_stride_y: 128,
        },
      },
      // 9 — save as animated WebP
      '9': {
        class_type: 'SaveAnimatedWEBP',
        inputs: {
          images: ['8', 0],
          filename_prefix: 'imagginary_motion',
          fps: 24,
          lossless: false,
          quality: 80,
          method: 'default',
        },
      },
    };
  }

  /**
   * Animates a panel in the cloud.
   *  - standard: MiniMax H3, 5 s with sound
   *  - premium:  Muse Video 2, 5 s with sound
   *  - veo:      Veo 3.1, paid by the user through their own Fal.ai key
   */
  async animatePanelCloud(imageData: string, prompt: string, engine: MotionEngine, onProgress?: ProgressFn): Promise<string> {
    const clip = engine === 'veo'
      ? await runCloudMedia('fal-veo', (api) => api.falVeo({ imageData, prompt }), onProgress)
      : await runCloudMedia('cloud-motion', (api) => api.cloudMotion({ imageData, prompt, premium: engine === 'premium' }), onProgress);
    telemetryService.track('motion_generated_cloud', { provider: engine });
    return clip;
  }

  async animatePanel(
    imageData: string,
    motionPrompt: string,
    onProgress?: (progress: number, message: string) => void
  ): Promise<string> {
    onProgress?.(3, 'Checking Wan 2.2 nodes...');

    const wanAvailable = await this.isNodeAvailable('WanVideoModelLoader');
    if (!wanAvailable) {
      throw new Error(
        'Wan 2.2 not installed in ComfyUI.\n' +
        'To install: follow the ComfyUI custom nodes setup guide in the project README.\n' +
        'Generation time: ~20–40 min on Apple Silicon (block swap enabled).'
      );
    }

    onProgress?.(5, 'Checking Wan 2.2 model files...');
    const models = await this.discoverWanModels();
    if (!models.available) {
      throw new Error('WAN_MODEL_UNAVAILABLE');
    }

    onProgress?.(8, 'Uploading source image to ComfyUI...');
    const imageName = await this.uploadImageToComfyUI(imageData, `imagginary_wan_src_${Date.now()}.png`);

    onProgress?.(10, 'Submitting workflow to ComfyUI...');
    const workflow = this.buildAnimaticWorkflow({ imageName, motionPrompt, ...models });

    const prompt_id = await this.queueWorkflow(workflow);
    onProgress?.(12, 'Queued — ~3–8 min on Apple Silicon · Faster in Pro via cloud...');
    return this.pollForVideoCompletion(prompt_id, onProgress);
  }

  private pollForVideoCompletion(promptId: string, onProgress?: ProgressFn): Promise<string> {
    // Wan 2.2 with block swap on Apple Silicon can take 20–40 min
    return this.waitForOutput(promptId, 60 * 60, 'Animating — this can take a while on a local GPU', onProgress);
  }

  private pollForCompletion(promptId: string, onProgress?: ProgressFn): Promise<string> {
    // The first job also loads the model, which takes minutes on slower machines
    return this.waitForOutput(promptId, 10 * 60, 'Generating...', onProgress);
  }

  /** Waits for a ComfyUI job and returns its first picture or clip as a data URL. */
  private async waitForOutput(promptId: string, maxSeconds: number, label: string, onProgress?: ProgressFn): Promise<string> {
    const base = await getComfyBaseUrl();
    let started = Date.now(); // restarts while other jobs are ahead in the queue
    let lostSince = 0;
    let missing = 0;

    while (Date.now() - started < maxSeconds * 1000) {
      await sleep(1000);

      let entry: HistoryEntry | undefined;
      let queue: { queue_running?: [number, string][]; queue_pending?: [number, string][] };
      try {
        entry = (await (await fetch(`${base}/history/${promptId}`)).json() as Record<string, HistoryEntry>)[promptId];
        queue = await (await fetch(`${base}/queue`)).json();
        lostSince = 0;
      } catch {
        // A short gap is normal while a model loads; a long one means ComfyUI is gone.
        lostSince ||= Date.now();
        if (Date.now() - lostSince > 60_000) throw new Error('ComfyUI stopped responding. Restart it and try again.');
        continue;
      }

      if (entry?.status?.status_str === 'error') {
        const messages = entry.status.messages ?? [];
        if (messages.some(([type]) => type === 'execution_interrupted')) throw new CloudFeatureError('Canceled', 'canceled');
        const failure = messages.find(([type]) => type === 'execution_error')?.[1];
        throw new Error(`ComfyUI could not finish: ${failure?.exception_message?.trim() ?? 'unknown error'}`);
      }

      if (entry?.status?.completed) {
        onProgress?.(92, 'Retrieving the result...');
        const file = Object.values(entry.outputs).flatMap((o) => o.gifs ?? o.images ?? [])[0];
        if (!file) throw new Error('ComfyUI finished but returned no file. Please try again.');
        const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder ?? '', type: file.type });
        const res = await fetch(`${base}/view?${query}`);
        if (!res.ok) throw new Error('Could not load the result from ComfyUI. Please try again.');
        const data = await blobToBase64(await res.blob());
        onProgress?.(100, 'Complete');
        return data;
      }

      const waiting = (queue.queue_pending ?? []).findIndex((item) => item[1] === promptId);
      const running = (queue.queue_running ?? []).some((item) => item[1] === promptId);
      missing = waiting < 0 && !running && !entry ? missing + 1 : 0;
      if (waiting >= 0) {
        started = Date.now();
        onProgress?.(10, `Queue position: ${waiting + 1}...`);
      } else if (running) onProgress?.(10 + 78 * (1 - Math.exp(-(Date.now() - started) / (maxSeconds * 150))), label);
      // Not queued, not running and not finished, several times in a row: it was removed.
      if (missing >= 5) throw new CloudFeatureError('Canceled', 'canceled');
    }
    throw new Error('ComfyUI took too long. It may be overloaded or short of memory.');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export const comfyUIService = new ComfyUIService();
