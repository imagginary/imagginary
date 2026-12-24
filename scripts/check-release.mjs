/**
 * Stops a release that installed apps could not update to.
 *
 *   node scripts/check-release.mjs <folder with the release files> <version>
 *
 * Every latest*.yml must name this version, and every file it lists must be there, whole.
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
    if (!entries.some(([, url]) => installer.test(url))) problems.push(`${list} names no file that the app can update from`);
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
