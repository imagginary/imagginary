/**
 * Keeps work that was never saved as a file. It is written to one file of the app and comes
 * back at the next start, also after a crash. Closing the window waits until that is done.
 */
import fs from 'node:fs';

export function registerUnsavedWork({ app, ipcMain, file, maxSize = Infinity, waitMs = 8000 }) {
  let listening = false; // the window has started and can answer
  let quitting = false;
  let mayClose = false;
  let finish = null;

  ipcMain.handle('unsaved-keep', async (_event, project) => {
    try {
      const text = JSON.stringify(project);
      if (text.length > maxSize) return { success: false, error: 'Too large' };
      fs.writeFileSync(`${file}.saving`, text, 'utf8');
      fs.renameSync(`${file}.saving`, file);
      return { success: true };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('unsaved-clear', async () => {
    try { fs.rmSync(file, { force: true }); return { success: true }; } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('unsaved-load', async () => {
    listening = true;
    try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; }
  });
  ipcMain.on('work-kept', () => finish?.());
  app.on('before-quit', () => { quitting = true; });

  return {
    /** Closes without asking the window, for an update that is about to restart the app. */
    release: () => { mayClose = true; },
    guard: (win) => {
      win.on('close', (event) => {
        if (mayClose || !listening || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
        event.preventDefault();
        if (finish) return;
        const timer = setTimeout(() => finish?.(), waitMs); // a window that hangs must still close
        finish = () => {
          clearTimeout(timer);
          finish = null;
          mayClose = true;
          if (quitting) app.quit(); else if (!win.isDestroyed()) win.close();
        };
        win.webContents.send('keep-work');
      });
      win.on('closed', () => { listening = false; mayClose = false; }); // on a Mac the app stays and can open a new one
    },
  };
}
