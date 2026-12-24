const words = (name: string) => name.toLowerCase().replace(/\(.*?\)/g, ' ').split(/[^\p{L}\p{N}'’]+/u).filter(Boolean);

/** The same person or place, however a shot writes the name. "Anna (older)" is not Anna: she looks different. */
export const nameKey = (name: string) => name.toLowerCase().replace(/\((v\.? ?o\.?|o\.? ?s\.?|o\.? ?c\.?|cont['’]?d\.?)\)/g, ' ').replace(/\s+/g, ' ').trim();

/** Shots of one detail, where neither the person nor the place is really seen. */
export const isDetailShot = (shotType?: string | null) => /insert|extreme close|detail/i.test(shotType ?? '');

/** Keeps the texts of a model's answer like { "Maya": "…" }, whatever else it put there. */
export function textByName(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1].trim()).map(([name, text]) => [name, text.trim()]));
}

/**
 * The project's characters that a script's names stand for. "DETECTIVE KANE" and "Kane (V.O.)" are
 * Kane, unless two characters would fit: then only an exact name counts.
 */
export function matchCharacters<T extends { name: string }>(names: string[], characters: T[]): T[] {
  const found = new Set<T>();
  for (const name of names) {
    const wanted = words(name);
    if (!wanted.length) continue;
    const exact = characters.filter((c) => words(c.name).join(' ') === wanted.join(' '));
    const partly = characters.filter((c) => {
      const own = words(c.name);
      return own.length > 0 && (own.every((w) => wanted.includes(w)) || wanted.every((w) => own.includes(w)));
    });
    if (exact.length) exact.forEach((c) => found.add(c));
    else if (partly.length === 1) found.add(partly[0]);
  }
  return characters.filter((c) => found.has(c));
}

/** The names from `known` that a shot is about. Small local models describe people and places, but forget to list them. */
export function namesIn(description: string, known: string[]): string[] {
  const said = words(description);
  return known.filter((name) => { const own = words(name); return own.length > 0 && said.some((_, i) => own.every((w, n) => said[i + n]?.replace(/['’]s$/, '') === w)); });
}

type Shot = { shotDescription: string; shotType: string; place?: string };

/**
 * Adds how the people and the place look to a shot. Every panel is drawn from its own text, so without
 * this a woman of 45 with a grey braid is young and dark-haired in the next panel, in another kitchen.
 * Not in shots of one detail: "barefoot" would put a foot into a picture of two hands.
 */
export function addLooks({ shotDescription: description, shotType, place }: Shot, names: string[], looks: Record<string, string>, places: Record<string, string> = {}): string {
  if (isDetailShot(shotType)) return description;
  const known = Object.entries(looks).map(([name, look]) => ({ name, look: String(look ?? '').trim() }));
  const people = new Set(names.flatMap((name) => {
    const same = known.filter((k) => nameKey(k.name) === nameKey(name));
    return same.length ? same : matchCharacters([name], known);
  }));
  const said = new Set(words(description));
  const missing = known.filter((k) => people.has(k)).filter(({ look }) => {
    const parts = words(look).filter((w) => w.length > 3 || /\d/.test(w));
    return parts.length > 0 && parts.filter((w) => said.has(w)).length < parts.length * 0.6;
  });
  const here = Object.entries(places).filter(([name, look]) => place && look.trim() && nameKey(name) === nameKey(place)).map(([name, look]) => ({ name, look }));
  return [description.trim(), ...[...missing, ...here].map(({ name, look }) => `${name}: ${look.trim().replace(/[.\s]+$/, '')}.`)].join(' ');
}
