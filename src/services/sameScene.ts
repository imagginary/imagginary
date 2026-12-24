import type { Panel } from '../types';
import { isDetailShot, nameKey } from './scriptCharacters';

/** A finished panel that the next one has to match. */
export interface EarlierPanel { image: string; samePlace: boolean }

const MAX_EARLIER = 3;

/**
 * The finished panels of the same script that show the people and the place of `panel`: for each person
 * the first one they are in, for the place the first one and the latest one, which shows what has changed
 * since (an open door). Panels before this one come first. A panel that is drawn again can also follow later ones.
 */
export function earlierPanels(panel: Panel, panels: Panel[], styleId: string): EarlierPanel[] {
  const { scene } = panel;
  if (!scene) return [];
  const usable = (p: Panel) => p.id !== panel.id && p.scene?.script === scene.script && !!p.generatedImageData && p.styleProfileId === styleId;
  const at = panels.findIndex((p) => p.id === panel.id);
  const before = panels.slice(0, Math.max(at, 0)).filter(usable);
  const all = [...before, ...panels.slice(at + 1).filter(usable)];

  const here = (p: Panel) => !!scene.place && !!p.scene?.place && nameKey(p.scene.place) === nameKey(scene.place);
  const shows = (name: string) => (p: Panel) => p.scene!.people.some((n) => nameKey(n) === nameKey(name));
  const clear = all.filter((p) => !isDetailShot(p.shotType ?? p.structuredPrompt?.shotType));

  const picks = [
    all.find(here),
    before.filter(here).pop(),
    ...scene.people.map((name) => clear.find((p) => shows(name)(p) && here(p)) ?? clear.find(shows(name))),
  ].filter((p): p is Panel => !!p);
  return [...new Set(picks)].slice(0, MAX_EARLIER)
    .sort((a, b) => panels.indexOf(a) - panels.indexOf(b))
    .map((p) => ({ image: p.generatedImageData!, samePlace: here(p) }));
}
