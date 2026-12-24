import { creditCost } from './LicenseService';
import { runCloudMedia } from './CloudService';
import type { ProgressFn } from './CloudService';
import { FEATURES } from '../../supabase/functions/_shared/pricing';

/** Length of a voice line in seconds, or null if it cannot be read. */
export function audioSeconds(path: string): Promise<number | null> {
  return new Promise((resolve) => {
    const audio = new Audio(fileUrl(path));
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => resolve(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => resolve(null);
  });
}

/** A file:// address that also works for paths with spaces, # or % and for Windows drives. */
export function fileUrl(path: string): string {
  const encoded = path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
  return `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`;
}

class LipSyncService {
  readonly maxSeconds = FEATURES.lipsync.maxUnits;

  cost(seconds: number): number { return creditCost('lipsync', seconds); }

  /** Makes the panel's character speak the voice line. Returns an MP4 data URL. */
  generate(imageData: string, audioPath: string, onProgress?: ProgressFn): Promise<string> {
    return runCloudMedia('cloud-lipsync', (api) => api.cloudLipSync({ imageData, audioPath }), onProgress);
  }
}

export const lipSyncService = new LipSyncService();
