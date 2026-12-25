/** Work that was never saved as a file must survive closing the window. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerUnsavedWork } from '../public/unsavedWork.mjs';

function start({ waitMs = 5000, answer = true } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'unsaved-')), 'unsaved-project.imagginary');
  const handlers = {}, ipcMain = Object.assign(new EventEmitter(), { handle: (name, fn) => { handlers[name] = fn; } });
  const win = new EventEmitter(), log = [];
  let open = true;
  win.isDestroyed = () => !open;
  win.webContents = { isDestroyed: () => !open, isCrashed: () => false, send: (channel) => {
    log.push(channel);
    if (answer) handlers['unsaved-keep'](null, { title: 'My film' }).then(() => ipcMain.emit('work-kept'));
  } };
  win.close = () => { let stopped = false; win.emit('close', { preventDefault: () => { stopped = true; } }); if (!stopped) { open = false; log.push('closed'); win.emit('closed'); } };
  const app = new EventEmitter();
  app.quit = () => { app.emit('before-quit'); win.close(); };
  const work = registerUnsavedWork({ app, ipcMain, file, waitMs });
  work.guard(win);
  return { file, handlers, win, app, work, log };
}
const soon = (ms = 40) => new Promise((r) => setTimeout(r, ms));

test('closing the window or quitting first keeps the work, and it comes back', async () => {
  for (const how of ['close', 'quit']) {
    const t = start();
    assert.equal(await t.handlers['unsaved-load'](), null); // the window has started
    if (how === 'quit') t.app.quit(); else t.win.close();
    assert.deepEqual(t.log, ['keep-work']);
    await soon();
    assert.deepEqual(t.log, ['keep-work', 'closed']);
    assert.deepEqual(await t.handlers['unsaved-load'](), { title: 'My film' });
    await t.handlers['unsaved-clear']();
    assert.equal(await t.handlers['unsaved-load'](), null);
  }
});

test('a window that hangs, has not started or is restarted by an update still closes', async () => {
  const hangs = start({ waitMs: 20, answer: false });
  await hangs.handlers['unsaved-load']();
  hangs.win.close();
  hangs.win.close(); // an impatient second click
  await soon(80);
  assert.deepEqual(hangs.log, ['keep-work', 'closed']);
  const early = start();
  early.win.close();
  assert.deepEqual(early.log, ['closed']);
  const update = start();
  await update.handlers['unsaved-load']();
  update.work.release();
  update.win.close();
  assert.deepEqual(update.log, ['closed']);
});

test('a damaged copy is no reason not to start', async () => {
  const t = start();
  fs.writeFileSync(t.file, '{"title": "My fi');
  assert.equal(await t.handlers['unsaved-load'](), null);
});
