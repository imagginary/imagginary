const words = (name: string) => name.toLowerCase().replace(/\(.*?\)/g, ' ').split(/[^\p{L}\p{N}'’]+/u).filter(Boolean);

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

/**
 * Adds how people look to a shot that names them without saying it. Every panel is drawn from its
 * own text alone, so without this a woman of 45 with a grey braid is young and dark-haired in the next panel.
 * Not in shots of one detail: "barefoot" would put a foot into a picture of two hands.
 */
export function addLooks({ shotDescription: description, shotType }: { shotDescription: string; shotType: string }, names: string[], looks: Record<string, string>): string {
  if (/insert|extreme close|detail/i.test(shotType)) return description;
  const known = Object.entries(looks).map(([name, look]) => ({ name, look: String(look ?? '').trim() }));
  const said = new Set(words(description));
  const missing = matchCharacters(names, known).filter(({ look }) => {
    const parts = words(look).filter((w) => w.length > 3 || /\d/.test(w));
    return parts.length > 0 && parts.filter((w) => said.has(w)).length < parts.length * 0.6;
  });
  return [description.trim(), ...missing.map(({ name, look }) => `${name}: ${look.replace(/[.\s]+$/, '')}.`)].join(' ');
}
