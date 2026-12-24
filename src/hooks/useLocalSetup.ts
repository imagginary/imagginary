import { useEffect, useState } from 'react';
import { NO_SETUP } from '../services/localDrawing';
import type { LocalSetupState } from '../types/electron';

/** Follows the setup for drawing on this computer, which runs in the main process. */
export function useLocalSetup(): LocalSetupState {
  const [setup, setSetup] = useState<LocalSetupState>(NO_SETUP);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.getLocalSetup) return;
    const stop = api.onLocalSetup(setSetup);
    api.getLocalSetup().then(setSetup).catch(() => { /* the next change brings it */ });
    return stop;
  }, []);
  return setup;
}
