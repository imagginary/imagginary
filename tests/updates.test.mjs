/** Getting a new version to people: the message in the app, and the check before a release. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerUpdates } from '../public/updates.mjs';
import { releaseProblems } from '../scripts/check-release.mjs';

test('the window hears about a new version once it is ready, and only then can it be installed', async () => {
  const handlers = {}, sent = [], logged = [];
  let installed = 0;
  const autoUpdater = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => { autoUpdater.emit('error', new Error('no zip')); throw new Error('no zip'); },
    quitAndInstall: () => { installed++; },
  });
  const updates = registerUpdates({
    autoUpdater, ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    send: (...message) => sent.push(message), log: (...words) => logged.push(words.join(' ')),
  });
  await updates.check();
  assert.deepEqual(logged, ['[update] no zip']);
  assert.equal(handlers['get-ready-update'](), null);
  assert.equal(handlers['install-update'](), false);
  assert.equal(installed, 0);

  autoUpdater.emit('update-downloaded', { version: '1.1.0' });
  assert.deepEqual(sent, [['update-ready', '1.1.0']]);
  assert.equal(handlers['get-ready-update'](), '1.1.0'); // for a window that opens later
  assert.equal(handlers['install-update'](), true);
  assert.equal(installed, 1);
});

test('an app that stays open keeps looking until a new version is ready', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let looked = 0;
  const autoUpdater = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => { looked++; if (looked === 1) { autoUpdater.emit('error', new Error('offline')); throw new Error('offline'); } },
    quitAndInstall: () => {},
  });
  const updates = registerUpdates({ autoUpdater, ipcMain: { handle: () => {} }, send: () => {}, log: () => {} });
  const stop = updates.watch();
  assert.equal(looked, 1); // at once
  t.mock.timers.tick(4 * 60 * 60 * 1000);
  assert.equal(looked, 2); // again later, although the first time failed
  autoUpdater.emit('update-downloaded', { version: '1.1.1' });
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(looked, 2); // it is there already
  stop();
});

test('a release that installed apps could not update to is stopped', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const list = (name, version, files) => fs.writeFileSync(path.join(dir, name), [`version: ${version}`, 'files:',
    ...files.map((f) => `  - url: ${f}\n    sha512: ${createHash('sha512').update(f).digest('base64')}\n    size: ${f.length}`), `path: ${files[0]}`].join('\n'));
  for (const f of ['App.exe', 'App.exe.blockmap', 'App.zip', 'App.zip.blockmap', 'App.dmg', 'App.AppImage']) fs.writeFileSync(path.join(dir, f), f);
  list('latest.yml', '1.1.0', ['App.exe']);
  list('latest-mac.yml', '1.1.0', ['App.zip', 'App.dmg']);
  list('latest-linux.yml', '1.1.0', ['App.AppImage']);
  assert.deepEqual(releaseProblems(dir, '1.1.0'), []);

  // What went wrong with 1.0.97
  assert.match(releaseProblems(dir, '1.1.1').join(), /latest\.yml says version 1\.1\.0, not 1\.1\.1/);
  fs.rmSync(path.join(dir, 'App.exe.blockmap'));
  assert.deepEqual(releaseProblems(dir, '1.1.0'), ['App.exe.blockmap is missing, so every update would download the whole app']);
  fs.writeFileSync(path.join(dir, 'App.exe.blockmap'), 'map');
  fs.rmSync(path.join(dir, 'App.zip'));
  assert.deepEqual(releaseProblems(dir, '1.1.0'), ['App.zip is missing, but latest-mac.yml names it']);
  list('latest-mac.yml', '1.1.0', ['App.dmg']);
  assert.deepEqual(releaseProblems(dir, '1.1.0'), ['latest-mac.yml names no file that the app can update from']);
  fs.writeFileSync(path.join(dir, 'App.dmg'), 'half');
  assert.match(releaseProblems(dir, '1.1.0').join(), /App\.dmg is not the file/);
  fs.rmSync(path.join(dir, 'latest.yml'));
  assert.match(releaseProblems(dir, '1.1.0').join(), /latest\.yml is missing/);
});
