import type { Panel } from '../types';

export function createEmptyPanel(order: number): Panel {
  return {
    id: `panel_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    order,
    shotDescription: '',
    structuredPrompt: null,
    generatedImagePath: null,
    generatedImageData: null,
    shotType: null,
    angle: null,
    mood: null,
    characters: [],
    notes: '',
    duration: 3,
    motionDescription: '',
    motionClipPath: null,
    motionClipData: null,
    poseClipPath: null,
    poseClipData: null,
    voicePath: null,
    voiceCharacterId: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

const NOT_CONTENT = new Set(['id', 'order', 'createdAt', 'updatedAt']);

/** True as long as nobody has written, drawn or set anything in the panel. */
export function isUntouchedPanel(panel: Panel): boolean {
  const blank = createEmptyPanel(0) as unknown as Record<string, unknown>;
  return Object.entries(panel).every(([key, value]) =>
    NOT_CONTENT.has(key) || value === undefined || JSON.stringify(value) === JSON.stringify(blank[key]));
}
