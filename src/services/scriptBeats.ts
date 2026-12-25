import { namesIn } from './scriptCharacters';

/** One thing a script lets us see, in the script's own words. */
export interface Beat { text: string; place: string; time?: string }

const HEADING = /^\s*(?:\d+[A-Z]?\.?\s+)?((?:INT|EXT|EST|I\/E)\b[.\s/]*(?:INT|EXT)?\b\.?)\s*(.*)$/;
const TRANSITION = /^\s*(FADE (IN|OUT)|CUT TO|DISSOLVE TO|SMASH CUT|MATCH CUT|THE END|TITLE)\b.*$/;
// A name on its own line in capitals, also "KANE (V.O.)". Not "BANG!" and not a whole sentence.
const CUE = /^\s*@?(?=.*\p{Lu})[\p{Lu}\p{N} .'’\-#]{2,40}(\s*\([^)]*\))?\s*:?\s*$/u;

const sentences = (text: string) => text.match(/[^.!?…]+(?:[.!?…]+["'”’)]*|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [];

/**
 * Splits a script into what can be seen, in order. A small local model leaves out a third of a script
 * when it has to do this itself, so it only gets to say how each part is best filmed.
 */
export function scriptBeats(script: string): Beat[] {
  const beats: Beat[] = [];
  const isScript = script.split('\n').some((l) => HEADING.test(l));
  const full = isScript ? 130 : 0; // a paragraph of a script is mostly one picture, a sentence of a story too
  let place = '', time: string | undefined, spoken = false;
  const add = (text: string) => {
    const parts = sentences(text.replace(/\s+/g, ' ').trim());
    for (let i = 0; i < parts.length;) {
      let shot = parts[i++];
      // "She turns. Nobody." is one picture.
      while (i < parts.length && (parts[i].length < (isScript ? 25 : 12) || shot.length + parts[i].length < full)) shot += ` ${parts[i++]}`;
      beats.push({ text: shot, place, time });
    }
  };
  for (const block of script.replace(/\r/g, '').split(/\n\s*\n/)) {
    let action = '';
    const lines = block.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    // Some programs put an empty line between a name and its words.
    if (isScript && lines.length === 1 && CUE.test(lines[0]) && !HEADING.test(lines[0]) && !TRANSITION.test(lines[0]) && !/LATER|CONTINUOUS|MONTAGE|INTERCUT/.test(lines[0])) { spoken = true; continue; }
    if (spoken && !lines.some((l) => HEADING.test(l))) { spoken = lines.every((l) => /^\s*\(.*\)\s*$/.test(l)); continue; }
    spoken = false;
    for (let i = 0; i < lines.length; i++) {
      const heading = lines[i].match(HEADING);
      if (heading) {
        add(action); action = '';
        const parts = heading[2].split(/\s+[-–—]+\s+/);
        time = parts.length > 1 ? parts.pop()!.trim() : undefined;
        place = parts.join(', ').trim().toLowerCase();
      } else if (TRANSITION.test(lines[i])) { /* nothing to see */ }
      else if (CUE.test(lines[i]) && i + 1 < lines.length) break; // the rest of the block is spoken
      else action += ` ${lines[i].trim()}`;
    }
    add(action);
  }
  // A bare name or sound between two scenes is no picture of its own.
  return isScript ? beats.filter((b) => b.text.length > 3) : beats;
}

/** Who is in each beat. "She turns" is about whoever was seen before. */
export function peopleIn(beats: Beat[], known: string[]): string[][] {
  let last: string[] = [];
  return beats.map(({ text }) => {
    const here = known.filter((name) => namesIn(text, [name]).length || namesIn(text, [name.trim().split(/\s+/).pop() ?? name]).length);
    if (here.length) last = here;
    return here.length ? here : /\b(he|she|they|his|her|him|them|their)\b/i.test(text) ? last : [];
  });
}

/** The reader's words for a shot, unless they forget the people the script puts into it. */
export function subjectFor(read: string, beat: Beat, people: string[]): string {
  const forgot = people.length > 0 && !people.some((name) => name.toLowerCase().split(/\s+/).some((w) => w.length > 2 && read.toLowerCase().includes(w)));
  return read && !forgot ? read : beat.text.slice(0, 160);
}

/** Different shot types when the reader had no idea: the place first, then people, then things from close by. */
export function shotTypeFor(beats: Beat[], i: number, people: string[]): string {
  if (i === 0 || beats[i - 1].place !== beats[i].place) return 'wide shot';
  return people.length > 1 ? 'two-shot' : people.length ? (i % 2 ? 'medium shot' : 'close-up') : 'insert shot';
}
