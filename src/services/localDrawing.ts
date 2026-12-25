import type { ServiceStatus } from '../types';
import type { LocalSetupState } from '../types/electron';

/** Can this computer draw, and if not, what does the user need to know? */
export interface LocalDrawing {
  ready: boolean;
  /** Something is happening by itself: the user only has to wait. */
  busy: boolean;
  title: string;
  text: string;
  /** What the button does that starts or repairs the setup. */
  action: 'Set up' | 'Try again' | 'Start again' | null;
  /** Downloads are running that the user can stop. */
  canStop: boolean;
}

export const NO_SETUP: LocalSetupState = { phase: 'off', step: 0, message: '', percent: null, error: null, download: false, card: false, faster: null };

/** Drawing works, and it is about to become faster. */
export function fasterDrawing({ faster }: LocalSetupState): LocalDrawing | null {
  if (!faster) return null;
  return faster === 'loading'
    ? { ready: true, busy: true, action: null, canStop: true, title: 'Getting faster drawing for your graphics card', text: 'About 3 GB, only once. You can go on drawing meanwhile.' }
    : { ready: true, busy: false, action: null, canStop: false, title: 'Faster drawing is ready', text: 'Close Imagginary and open it again to use your graphics card.' };
}

export function localDrawing(setup: LocalSetupState, services: ServiceStatus, modelMissing: boolean | null, isPro: boolean): LocalDrawing {
  const say = (title: string, text: string, more: Partial<LocalDrawing> = {}): LocalDrawing =>
    ({ ready: false, busy: false, action: null, canStop: false, title, text, ...more });
  const meanwhile = isPro ? 'Until then your panels are drawn in the cloud.' : 'You can already write, import and arrange your shots.';

  if (services.ollama === 'connected' && services.comfyui === 'connected' && modelMissing === false) {
    return { ...say('Drawing on this computer is ready', ''), ready: true };
  }
  if (setup.phase === 'working') {
    return setup.download
      ? say('Setting up drawing on this computer', `Imagginary gets what this computer needs to draw for free: about ${setup.card ? 9 : 6} GB, only once. ${meanwhile}`, { busy: true, canStop: true })
      : say('Drawing on this computer is starting', 'This can take a minute.', { busy: true });
  }
  if (setup.phase === 'failed') return say('Drawing on this computer is not ready', setup.error ?? 'Please try again.', { action: 'Try again' });
  if (setup.phase === 'needed') {
    return say('Drawing on this computer is not set up',
      `It is free and needs about ${setup.card ? 9 : 6} GB, only once. ${isPro ? 'You do not need it: your panels are drawn in the cloud.' : 'Pro and Studio draw in the cloud without it.'}`, { action: 'Set up' });
  }
  if (services.ollama === 'checking' || services.comfyui === 'checking' || (services.comfyui === 'connected' && modelMissing === null)) return say('Looking for the drawing engine', 'This takes a few seconds.', { busy: true });
  if (setup.phase === 'ready') return say('Drawing on this computer has stopped', 'A part of it ended by itself.', { action: 'Start again' });

  // Started from the source code, where Ollama and ComfyUI are started by hand
  if (services.ollama !== 'connected') return say('Ollama is not running', 'Start it, make sure it has a model, and check its address in Settings → Advanced.');
  if (services.comfyui !== 'connected') return say('ComfyUI is not running', 'Start it, or check its address in Settings → Advanced.');
  return say('The drawing model is missing', 'It is downloaded once, about 2 GB.', { action: 'Set up' });
}
