/**
 * What two people in a shared project tell each other, and how the answers are merged.
 *
 * The project is cut into parts: one for the project itself, one for each panel and one for
 * each character. Only parts that changed are sent. Every part has a version, and the newest
 * version wins, so an old message can never undo a newer change.
 *
 * Pictures are too large for a message. A part only names its picture, and whoever does not
 * have that picture yet asks for it (see SharedSession).
 */
import type { Character, Panel, Project, SharedPicture } from '../types';

export interface Part {
  /** 'project', 'panel:<id>' or 'character:<id>' */
  key: string;
  /** Version: the time of the change. */
  at: number;
  /** Who changed it. Decides when two versions have the same time. */
  by: string;
  /** null when the panel or character was deleted. */
  value: Record<string, unknown> | null;
}

/** Things that only make sense on the computer that made them. */
const LOCAL_PANEL = [
  'generatedImageData', 'generatedImagePath', 'sharedPicture', 'motionClipData', 'motionClipPath', 'poseClipData', 'poseClipPath',
  'lipSyncData', 'lipSyncPath', 'voicePath', 'editHistory', 'revisions', 'order', 'updatedAt',
];
const LOCAL_CHARACTER = [
  'referenceImageData', 'referenceImagePath', 'sharedPicture', 'referenceImages', 'multiViewData', 'multiViewPaths', 'multiViewStatus',
  'meshPath', 'glbPath', 'turntableVideoPath', 'updatedAt',
];

const LOCAL_PROJECT = ['filePath', 'updatedAt', 'sharedStep', 'panels', 'characters'];

type Item = Panel | Character;
const isPanel = (item: Item): item is Panel => 'shotDescription' in item;
export const pictureOf = (item: Item): string | null => (isPanel(item) ? item.generatedImageData : item.referenceImageData);

const hashes = new Map<string, { data: string; hash: string }>();

/** A short name for a picture. Kept per panel, because a picture has millions of characters. */
function hashOf(owner: string, data: string | null): string {
  if (!data) return '';
  const known = hashes.get(owner);
  if (known?.data === data) return known.hash;
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < data.length; i++) {
    const c = data.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  const hash = `${data.length.toString(36)}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
  hashes.set(owner, { data, hash });
  return hash;
}

/**
 * The name under which the team knows this picture. A received picture is not the same file as
 * the original, so it keeps the original's name for as long as nobody replaces it.
 */
export function pictureId(item: Item): string {
  const hash = hashOf(item.id, pictureOf(item));
  return item.sharedPicture && item.sharedPicture.hash === hash ? item.sharedPicture.id : hash;
}

/** JSON with sorted keys: the same content always gives the same text. */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v);
}

const without = (item: object, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(item).filter(([k, v]) => v !== undefined && !keys.includes(k)));

/** Cuts a project into its parts, each with the time it was last changed. */
export function partsOf(project: Project): Map<string, { value: Record<string, unknown>; changed: number }> {
  const { panels, characters, ...rest } = project;
  const parts = new Map<string, { value: Record<string, unknown>; changed: number }>();
  parts.set('project', {
    value: { ...without(rest, LOCAL_PROJECT), panelIds: panels.map((p) => p.id), characterIds: characters.map((c) => c.id) },
    changed: project.updatedAt ?? 0,
  });
  for (const p of panels) parts.set(`panel:${p.id}`, { value: { ...without(p, LOCAL_PANEL), picture: pictureId(p) }, changed: p.updatedAt ?? 0 });
  for (const c of characters) parts.set(`character:${c.id}`, { value: { ...without(c, LOCAL_CHARACTER), picture: pictureId(c) }, changed: c.updatedAt ?? c.createdAt ?? 0 });
  return parts;
}

/** The picture named by a part: keep the one that is here, or note that it is still missing. */
function withPicture<T extends Item>(local: T | undefined, item: T, id: string): T {
  const data = local ? pictureOf(local) : null;
  const path = local ? (isPanel(local) ? local.generatedImagePath : local.referenceImagePath) : null;
  const put = (d: string | null, p: string | null, sharedPicture?: SharedPicture): T =>
    (isPanel(item)
      ? { ...item, generatedImageData: d, generatedImagePath: p, sharedPicture }
      : { ...item, referenceImageData: d, referenceImagePath: p, sharedPicture });
  if (!id) return put(null, null);
  if (local && pictureId(local) === id) return put(data, path, local.sharedPicture);
  // The old picture stays visible until the new one is here.
  return put(data, path, { id, hash: hashOf(item.id, data), missing: true });
}

const EMPTY_PANEL = {
  generatedImageData: null, generatedImagePath: null, motionClipData: null, motionClipPath: null, poseClipData: null, poseClipPath: null,
  lipSyncData: null, lipSyncPath: null, voicePath: null, editHistory: [], revisions: [],
};
const EMPTY_CHARACTER = { referenceImageData: null, referenceImagePath: null, multiViewData: null, multiViewPaths: null, multiViewStatus: 'idle' as const };

/**
 * Puts parts from a teammate into the project. Things that only exist on this computer stay,
 * and no message can set them: a file path from elsewhere must not decide where this app reads or saves.
 */
export function applyParts(project: Project, parts: Part[]): Project {
  const panels = new Map(project.panels.map((p) => [p.id, p]));
  const characters = new Map(project.characters.map((c) => [c.id, c]));
  let head: Project = project;
  let panelIds = project.panels.map((p) => p.id);
  let characterIds = project.characters.map((c) => c.id);

  for (const { key, at, value } of parts) {
    const id = key.slice(key.indexOf(':') + 1);
    if (key === 'project' && value) {
      const { panelIds: ps, characterIds: cs, ...rest } = value as unknown as Project & { panelIds: string[]; characterIds: string[] };
      head = { ...head, ...without(rest, [...LOCAL_PROJECT, 'id']), updatedAt: Math.max(head.updatedAt ?? 0, at) };
      panelIds = Array.isArray(ps) ? ps : panelIds;
      characterIds = Array.isArray(cs) ? cs : characterIds;
    } else if (key.startsWith('panel:')) {
      if (!value) { panels.delete(id); continue; }
      const { picture, ...rest } = value;
      const local = panels.get(id);
      const mine = Object.fromEntries(Object.keys(EMPTY_PANEL).map((k) => [k, (local ?? EMPTY_PANEL)[k as keyof typeof EMPTY_PANEL]]));
      panels.set(id, withPicture(local, { ...mine, ...without(rest, LOCAL_PANEL), id, order: local?.order ?? 0, updatedAt: at } as unknown as Panel, String(picture ?? '')));
    } else if (key.startsWith('character:')) {
      if (!value) { characters.delete(id); continue; }
      const { picture, ...rest } = value;
      const local = characters.get(id);
      const mine = Object.fromEntries(LOCAL_CHARACTER.map((k) => [k, (local as Record<string, unknown> | undefined)?.[k] ?? (EMPTY_CHARACTER as Record<string, unknown>)[k]]).filter(([, v]) => v !== undefined));
      characters.set(id, withPicture(local, { ...mine, ...without(rest, LOCAL_CHARACTER), id, updatedAt: at } as unknown as Character, String(picture ?? '')));
    }
  }

  // The order comes from the project part. What it does not name yet goes to the end.
  const sorted = <T extends { id: string }>(items: Map<string, T>, ids: string[]): T[] =>
    [...ids.flatMap((id) => items.get(id) ?? []), ...[...items.values()].filter((x) => !ids.includes(x.id))];
  return {
    ...head,
    panels: sorted(panels, panelIds).map((p, i) => (p.order === i ? p : { ...p, order: i })),
    characters: sorted(characters, characterIds),
  };
}

/** Whether a teammate's picture is still on its way. A picture drawn here in the meantime ends the wait. */
export const isWaiting = (x: Item): boolean => !!x.sharedPicture?.missing && pictureId(x) === x.sharedPicture.id;

/** Everything whose picture is still on its way. */
export function missingPictures(project: Project): string[] {
  return [...new Set([...project.panels, ...project.characters].filter(isWaiting).map(pictureId))];
}

/** Finds a picture by its shared name. */
export function findPicture(project: Project, id: string): { data: string; path: string | null } | null {
  const owner = [...project.panels, ...project.characters].find((x) => pictureOf(x) && !isWaiting(x) && pictureId(x) === id);
  return owner ? { data: pictureOf(owner)!, path: isPanel(owner) ? owner.generatedImagePath : owner.referenceImagePath } : null;
}

/** Puts a received picture everywhere it is waited for. */
export function applyPicture(project: Project, id: string, data: string, path: string | null): Project {
  const waits = (x: Item) => isWaiting(x) && pictureId(x) === id;
  const mark = (x: Item): SharedPicture => ({ id, hash: hashOf(x.id, data) });
  return {
    ...project,
    panels: project.panels.map((p) => (waits(p) ? { ...p, generatedImageData: data, generatedImagePath: path, sharedPicture: mark(p) } : p)),
    characters: project.characters.map((c) => (waits(c) ? { ...c, referenceImageData: data, referenceImagePath: path, sharedPicture: mark(c) } : c)),
  };
}
