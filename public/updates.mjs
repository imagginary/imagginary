/** Fetches a new version in the background and tells the window once it only needs a restart. */
export function registerUpdates({ autoUpdater, ipcMain, send, log = console.error }) {
  let ready = null;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', ({ version }) => { ready = version; send('update-ready', version); });
  // Never shown to the user, but it must be in the log: updates failed for months without a trace.
  autoUpdater.on('error', (err) => log('[update]', err?.message ?? err));
  ipcMain.handle('get-ready-update', () => ready);
  ipcMain.handle('install-update', () => {
    if (ready) autoUpdater.quitAndInstall(false, true);
    return !!ready;
  });
  return { check: () => autoUpdater.checkForUpdates().catch(() => { /* the error event has logged it */ }) };
}
