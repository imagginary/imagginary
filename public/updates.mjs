/** Many people leave the app open for days, so looking only at the start is not enough. */
const CHECK_EVERY = 4 * 60 * 60 * 1000;

/** Fetches a new version in the background and tells the window once it only needs a restart. */
export function registerUpdates({ autoUpdater, ipcMain, send, beforeInstall = () => {}, log = console.error }) {
  let ready = null;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', ({ version }) => { ready = version; send('update-ready', version); });
  // Never shown to the user, but it must be in the log: updates failed for months without a trace.
  autoUpdater.on('error', (err) => log('[update]', err?.message ?? err));
  ipcMain.handle('get-ready-update', () => ready);
  ipcMain.handle('install-update', () => {
    if (ready) { beforeInstall(); autoUpdater.quitAndInstall(false, true); }
    return !!ready;
  });
  const check = async () => {
    if (ready) return; // it waits for a restart; looking again would fetch it again
    try { await autoUpdater.checkForUpdates(); } catch { /* the error event has logged it */ }
  };
  return {
    check,
    /** Looks now and then every few hours, so a check that failed without internet is made up for as well. */
    watch: (every = CHECK_EVERY) => {
      const timer = setInterval(check, every);
      timer.unref?.();
      check();
      return () => clearInterval(timer);
    },
  };
}
