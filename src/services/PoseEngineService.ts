/**
 * Pose engine: finds a pose from a description, draws its skeleton, and redraws the
 * panel's character in that pose — in the cloud for Pro and Studio, or with the local
 * OpenPose ControlNet.
 */

import {
  POSE_VOCABULARY,
  PoseTemplate,
  PoseKeyframe,
  SKELETON_CONNECTIONS,
  searchPoses,
  poseFigures,
  describePose,
  Joint,
} from '../data/PoseVocabulary';
import { licenseService, creditCost } from './LicenseService';
import { comfyUIService } from './ComfyUIService';
import { runCloudMedia } from './CloudService';
import type { ProgressFn } from './CloudService';

// ── Types ────────────────────────────────────────────────────────────────────

export interface PoseGenerationParams {
  /** Base image data URL (the storyboard panel). */
  imageData: string;
  /** User's natural-language description, e.g. "character raises arm defiantly". */
  description: string;
  /** Selected pose template IDs (in order). */
  poseTemplateIds: string[];
  /** In a pose with two people: the other person does it. */
  swapped?: boolean;
  /** What the panel shows. The local engine redraws most of the picture, so it needs to be told. */
  scene?: string;
  /** The names and looks of the panel's characters. In a pose with two people they help to keep the two apart. */
  cast?: string;
  onProgress?: ProgressFn;
}

export interface PoseGenerationResult {
  /** Base64 PNG data URL of the posed panel image. */
  imageData: string;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Linear interpolation for a single joint, handling nulls. */
function lerpJoint(a: Joint | null, b: Joint | null, t: number): Joint | null {
  if (!a || !b) return t < 0.5 ? a : b;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Easing functions. */
const easing = {
  linear: (t: number) => t,
  'ease-in': (t: number) => t * t,
  'ease-out': (t: number) => t * (2 - t),
  'ease-in-out': (t: number) => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t,
};

/**
 * Interpolate between two keyframes producing `count` intermediate frames
 * (not including the start frame; including the end frame).
 */
export function interpolateKeyframes(
  from: PoseKeyframe,
  to: PoseKeyframe,
  count: number
): PoseKeyframe[] {
  const easeFn = easing[to.easing ?? 'ease-in-out'];
  const frames: PoseKeyframe[] = [];
  for (let i = 1; i <= count; i++) {
    const t = easeFn(i / count);
    const joints = from.joints.map((j, idx) => lerpJoint(j, to.joints[idx] ?? null, t));
    frames.push({ joints });
  }
  return frames;
}

/**
 * Resolve an ordered list of template IDs to PoseKeyframes, expanding
 * each template's optional `.sequence` or just using its `.keyframe`.
 */
export function buildKeyframeSequence(templateIds: string[]): PoseKeyframe[] {
  const sequence: PoseKeyframe[] = [];
  for (const id of templateIds) {
    const template = POSE_VOCABULARY.find((p) => p.id === id);
    if (!template) continue;
    if (template.sequence && template.sequence.length > 0) {
      sequence.push(...template.sequence);
    } else {
      sequence.push(template.keyframe);
    }
  }
  return sequence;
}

/**
 * Given a full sequence of PoseKeyframes, produce a dense frame list
 * by interpolating `framesPerSegment` frames between each adjacent pair.
 */
export function expandSequence(
  keyframes: PoseKeyframe[],
  framesPerSegment = 12
): PoseKeyframe[] {
  if (keyframes.length === 0) return [];
  if (keyframes.length === 1) return [keyframes[0]];

  const frames: PoseKeyframe[] = [keyframes[0]];
  for (let i = 0; i < keyframes.length - 1; i++) {
    frames.push(...interpolateKeyframes(keyframes[i], keyframes[i + 1], framesPerSegment));
  }
  return frames;
}

/**
 * Match pose template(s) from a natural-language description.
 * Returns up to `maxResults` templates, ranked by relevance. `people` is how many characters the panel has:
 * one person never gets a pose for two, and with two people those poses come first.
 */
export function matchPoseTemplates(description: string, maxResults = 3, people = 1): PoseTemplate[] {
  const found = searchPoses(description, POSE_VOCABULARY.length);
  const pairs = people > 1 ? found.filter((p) => p.partner) : [];
  return [...pairs, ...found.filter((p) => !p.partner)].slice(0, maxResults);
}

// ── SVG Renderer ─────────────────────────────────────────────────────────────

/**
 * Render a single PoseKeyframe as an SVG string (for thumbnail or export).
 * `width` and `height` define the SVG viewport.
 */
export function renderPoseToSVG(
  keyframe: PoseKeyframe,
  width = 120,
  height = 160
): string {
  const joints = keyframe.joints;

  // Build joint circles
  const circles = joints
    .map((j, i) => {
      if (!j) return '';
      const cx = (j.x * width).toFixed(1);
      const cy = (j.y * height).toFixed(1);
      // Head joints (0-4) are slightly larger
      const r = i < 5 ? 3.5 : 2.5;
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#a78bfa"/>`;
    })
    .join('');

  // Build skeleton lines
  const lines = SKELETON_CONNECTIONS.map(([a, b]) => {
    const ja = joints[a];
    const jb = joints[b];
    if (!ja || !jb) return '';
    const x1 = (ja.x * width).toFixed(1);
    const y1 = (ja.y * height).toFixed(1);
    const x2 = (jb.x * width).toFixed(1);
    const y2 = (jb.y * height).toFixed(1);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#7c3aed" stroke-width="2" stroke-linecap="round"/>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${lines}${circles}</svg>`;
}

/**
 * Render a single frame to a data URL for use in an <img> tag or canvas.
 */
export function renderPoseToDataURL(
  keyframe: PoseKeyframe,
  width = 120,
  height = 160
): string {
  const svg = renderPoseToSVG(keyframe, width, height);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// ── ComfyUI Workflow Builder ─────────────────────────────────────────────────

// The pose library uses the 17 COCO joints. The ControlNet was trained on OpenPose's own
// 18-joint drawing, which adds a neck and uses a fixed colour for every limb and joint.
// OpenPose counts from the character's own right, which is the left side of the picture.
const OPENPOSE_FROM_COCO = [0, -1, 5, 7, 9, 6, 8, 10, 11, 13, 15, 12, 14, 16, 1, 2, 3, 4];
const OPENPOSE_LIMBS: [number, number][] = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10],
  [1, 11], [11, 12], [12, 13], [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
];
const OPENPOSE_COLORS = [
  [255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0], [170, 255, 0], [85, 255, 0],
  [0, 255, 0], [0, 255, 85], [0, 255, 170], [0, 255, 255], [0, 170, 255], [0, 85, 255],
  [0, 0, 255], [85, 0, 255], [170, 0, 255], [255, 0, 255], [255, 0, 170], [255, 0, 85],
];
/** Poses are drawn in a box of a fixed shape, so that wide panels do not stretch the body: 3:4 for one person, 4:3 for two. */
export const poseBoxRatio = (people: number): number => (people > 1 ? 4 / 3 : 3 / 4);

/** Draws a pose as an OpenPose skeleton on black, at the size of the panel. */
export function renderPoseToOpenposePNG(figures: PoseKeyframe[], width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);

  const ratio = poseBoxRatio(figures.length);
  const boxHeight = Math.min(height, width / ratio);
  const boxWidth = boxHeight * ratio;
  const left = (width - boxWidth) / 2;
  const top = (height - boxHeight) / 2;

  const stick = Math.max(2, boxHeight / 128);
  ctx.lineCap = 'round';
  ctx.lineWidth = stick * 2;

  for (const { joints } of figures) {
    const [ls, rs] = [joints[5], joints[6]];
    const neck = ls && rs ? { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 } : null;
    const points = OPENPOSE_FROM_COCO.map((i) => {
      const joint = i < 0 ? neck : joints[i];
      return joint ? { x: left + joint.x * boxWidth, y: top + joint.y * boxHeight } : null;
    });

    OPENPOSE_LIMBS.forEach(([a, b], i) => {
      const [from, to] = [points[a], points[b]];
      if (!from || !to) return;
      ctx.strokeStyle = `rgb(${OPENPOSE_COLORS[i].map((c) => Math.round(c * 0.6)).join(',')})`;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    });
    points.forEach((point, i) => {
      if (!point) return;
      ctx.fillStyle = `rgb(${OPENPOSE_COLORS[i].join(',')})`;
      ctx.beginPath();
      ctx.arc(point.x, point.y, stick, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  return canvas.toDataURL('image/png');
}

/** The word "storyboard" stays out: it makes these models draw a page with several small pictures. */
export function localPosePrompt(pose: string, scene?: string, people = 1): string {
  // "solo" in the scene of a panel would remove the second person.
  const place = people > 1 ? scene?.replace(/\bsolo\b,?\s*/gi, '') : scene;
  return [`(${pose}:1.4)`, people > 1 && '(two people:1.3)', place || 'film still, dramatic light'].filter(Boolean).join(', ').replace(/\bstoryboard( panel| sketch)?\b/gi, 'drawing');
}

/** ComfyUI workflow: redraw the panel, guided by the skeleton. Core nodes only. */
export function buildPoseControlNetWorkflow(params: {
  panelImage: string; // names of images already uploaded to ComfyUI
  poseImage: string;
  checkpoint: string;
  prompt: string;
  seed?: number;
}): object {
  const { panelImage, poseImage, checkpoint, prompt, seed = Math.floor(Math.random() * 2 ** 32) } = params;
  return {
    '1':  { class_type: 'LoadImage',              inputs: { image: panelImage } },
    '2':  { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '3':  { class_type: 'CLIPTextEncode',         inputs: { text: prompt, clip: ['2', 1] } },
    '4':  { class_type: 'CLIPTextEncode',         inputs: { text: 'blurry, bad anatomy, extra limbs, multiple panels, picture frame, watermark, text, worst quality, low quality', clip: ['2', 1] } },
    '5':  { class_type: 'VAEEncode',              inputs: { pixels: ['1', 0], vae: ['2', 2] } },
    '6':  { class_type: 'LoadImage',              inputs: { image: poseImage } },
    '7':  { class_type: 'ControlNetLoader',       inputs: { control_net_name: 'control_v11p_sd15_openpose.pth' } },
    '8':  { class_type: 'ControlNetApply',        inputs: { conditioning: ['3', 0], control_net: ['7', 0], image: ['6', 0], strength: 1.0 } },
    '9':  { class_type: 'KSampler',               inputs: { model: ['2', 0], positive: ['8', 0], negative: ['4', 0], latent_image: ['5', 0], seed, steps: 25, cfg: 7, sampler_name: 'euler_ancestral', scheduler: 'karras', denoise: 0.8 } },
    '10': { class_type: 'VAEDecode',              inputs: { samples: ['9', 0], vae: ['2', 2] } },
    '11': { class_type: 'SaveImage',              inputs: { filename_prefix: 'imagginary_pose', images: ['10', 0] } },
  };
}

function imageSize(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('The panel image could not be read'));
    img.src = dataUrl;
  });
}

// ── Main Service ─────────────────────────────────────────────────────────────

class PoseEngineService {
  /** Redraws the panel with its character in the chosen pose. */
  async generatePoseAnimation({ imageData, description, poseTemplateIds, swapped, scene, cast, onProgress }: PoseGenerationParams): Promise<PoseGenerationResult> {
    const templates = poseTemplateIds.length > 0
      ? poseTemplateIds.map((id) => POSE_VOCABULARY.find((p) => p.id === id)).filter((t): t is PoseTemplate => !!t)
      : matchPoseTemplates(description);
    if (templates.length === 0) throw new Error('No matching pose found. Try describing the pose differently.');

    onProgress?.(5, 'Drawing the pose…');
    const figures = poseFigures(templates[0], swapped);
    const { width, height } = await imageSize(imageData);
    const poseImageData = renderPoseToOpenposePNG(figures, width, height);
    // Only the first pose is drawn, so only its name may describe the picture.
    const prompt = [description, templates[0].name, describePose(templates[0], swapped)].filter(Boolean).join(', ');

    if (licenseService.hasCredits(creditCost('pose'))) {
      const who = figures.length > 1 && cast ? ` The characters in image 1: ${cast}.` : '';
      return { imageData: await runCloudMedia('cloud-pose', (api) => api.cloudPose({ imageData, poseImageData, prompt: prompt + who, people: figures.length }), onProgress) };
    }
    return { imageData: await this.generateLocal(imageData, poseImageData, localPosePrompt(prompt, scene, figures.length), onProgress) };
  }

  private async generateLocal(imageData: string, poseImageData: string, prompt: string, onProgress?: ProgressFn): Promise<string> {
    onProgress?.(8, 'Checking the pose model…');
    const { installed } = await window.electronAPI!.checkControlnetOpenpose();
    if (!installed) throw new Error('CONTROLNET_NOT_INSTALLED');
    const checkpoint = await comfyUIService.getSd15Checkpoint();
    if (!checkpoint) throw new Error('The pose engine needs ComfyUI running with an SD 1.5 model, such as DreamShaper 8.');

    const stamp = Date.now();
    const [panelImage, poseImage] = await Promise.all([
      comfyUIService.uploadImageToComfyUI(imageData, `imagginary_pose_src_${stamp}.png`),
      comfyUIService.uploadImageToComfyUI(poseImageData, `imagginary_pose_map_${stamp}.png`),
    ]);
    const workflow = buildPoseControlNetWorkflow({ panelImage, poseImage, checkpoint, prompt });
    return comfyUIService.runImageWorkflow(workflow, onProgress);
  }

  /** Stops the running job. The pending call then fails with a "cancelled" error. */
  cancel(): void {
    window.electronAPI?.cancelCloud?.();
    window.electronAPI?.interruptComfyUI?.();
  }
}

export const poseEngineService = new PoseEngineService();
