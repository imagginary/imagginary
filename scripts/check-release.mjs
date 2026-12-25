/**
 * Stops a release that installed apps could not update to.
 *
 *   node scripts/check-release.mjs <folder with the release files> <version>
 *
 * Every latest*.yml must name this version, and every file it lists must be there, whole.
 * Windows and Mac also need the .blockmap of their installer. Without it, every update downloads
 * the whole app again instead of only what changed. (An AppImage has it inside.)
 * The versions of July 2026 had the wrong number and no zip for the Mac, so nobody was updated.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const NEEDED = { 'latest.yml': /\.exe$/, 'latest-mac.yml': /\.zip$/, 'latest-linux.yml': /\.AppImage$/ };

export function releaseProblems(folder, version) {
  const problems = [];
  for (const [list, installer] of Object.entries(NEEDED)) {
    const file = path.join(folder, list);
    if (!fs.existsSync(file)) { problems.push(`${list} is missing`); continue; }
    const text = fs.readFileSync(file, 'utf8');
    const says = /^version:\s*['"]?([^\s'"]+)/m.exec(text)?.[1];
    if (says !== version) problems.push(`${list} says version ${says}, not ${version}`);
    const entries = [...text.matchAll(/- url:\s*(\S+)\s+sha512:\s*(\S+)/g)];
    const from = entries.map(([, url]) => url).filter((url) => installer.test(url));
    if (!from.length) problems.push(`${list} names no file that the app can update from`);
    for (const url of from) if (!url.endsWith('.AppImage') && !fs.existsSync(path.join(folder, `${url}.blockmap`))) problems.push(`${url}.blockmap is missing, so every update would download the whole app`);
    for (const [, url, sha512] of entries) {
      const target = path.join(folder, url);
      if (!fs.existsSync(target)) problems.push(`${url} is missing, but ${list} names it`);
      else if (createHash('sha512').update(fs.readFileSync(target)).digest('base64') !== sha512) problems.push(`${url} is not the file that ${list} describes`);
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [folder, version] = process.argv.slice(2);
  const problems = releaseProblems(folder, version.replace(/^v/, ''));
  for (const p of problems) console.error(`✗ ${p}`);
  if (!problems.length) console.log(`✓ installed apps can update to ${version}`);
  process.exit(problems.length ? 1 : 0);
}
