import type { Panel, StructuredPrompt } from '../types';

export type OwnSettings = Partial<StructuredPrompt>;

const SHOT_SETTINGS = ['shotType', 'angle', 'mood'] as const;

const LABELS: [keyof StructuredPrompt, string][] = [
  ['shotType', 'shot type'], ['angle', 'camera angle'], ['subject', 'subject'], ['background', 'setting'],
  ['lighting', 'lighting'], ['timeOfDay', 'time of day'], ['mood', 'mood'],
];

type PanelSettings = Pick<Panel, 'shotType' | 'angle' | 'mood' | 'structuredPrompt' | 'ownSettings'>;

/** What the user set themself for a panel, as opposed to what the app read from their description. */
export function ownSettings(panel: PanelSettings | null | undefined): OwnSettings {
  if (!panel) return {};
  if (panel.ownSettings) return panel.ownSettings;
  // Projects saved before this was recorded: a value that differs from the reading is the user's.
  return Object.fromEntries(SHOT_SETTINGS.filter((k) => panel[k] && panel[k] !== panel.structuredPrompt?.[k]).map((k) => [k, panel[k]]));
}

/** The settings that still apply after the description changed. Edits to the old reading do not. */
export function keptSettings(own: OwnSettings): OwnSettings {
  return Object.fromEntries(SHOT_SETTINGS.filter((k) => own[k]).map((k) => [k, own[k]]));
}

/**
 * The prompt for the cloud picture models, which follow plain sentences closely: the user's own
 * words, then only what they set themself. The app's reading stays out, because it can be wrong
 * ("two hands" once became "two people").
 */
export function shotText(shot: { description: string; own?: OwnSettings; notes?: string; characters?: string; style?: string }): string {
  const own = shot.own ?? {};
  const settings = LABELS.filter(([k]) => own[k]?.trim()).map(([k, label]) => `${label}: ${own[k]!.trim()}`).join('; ');
  return [
    own.additionalDetails?.trim() || shot.description,
    settings && `These settings take priority: ${settings}`,
    shot.notes,
    shot.characters && `Characters: ${shot.characters}`,
    shot.style && `Style: ${shot.style}`,
  ].map((s) => s?.trim()).filter((s): s is string => !!s).map((s) => (/[.!?]["'”’]?$/.test(s) ? s : `${s}.`)).join(' ');
}

/** "CONTINUOUS" and "LATER" in a script are no times of day: those shots take the time of the shot before. */
export function clockTimes(times: (string | undefined)[]): string[] {
  let now = 'day';
  return times.map((time) => {
    if (time && !/^\W*(continuous|(moments?|minutes?|hours?|much)?\s*later|same( time)?)\W*$/i.test(time)) now = time.trim().toLowerCase();
    return now;
  });
}

const PEOPLE = /\b(man|men|woman|women|person|people|someone|somebody|figure|boy|girl|child|children|couple|character|detective|seaman|sailor|hands?|his|her|he|she|they)\b/i;
const ENGLISH = /\b(the|an?|of|with|and|at|is|on)\b/i;

/** What a shot shows. If the reader added a person the description does not mention, the user's own words are used. */
export function subjectOf(read: string, description: string): string {
  const invented = PEOPLE.test(read) && ENGLISH.test(description) && !PEOPLE.test(description);
  return read && !invented ? read : description.trim().slice(0, 120);
}
