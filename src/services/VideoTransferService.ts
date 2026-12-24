/** Checks reference videos and moves a panel's character the way the person in the video moves. */
import { VideoValidationResult } from '../types';
import { runCloudMedia } from './CloudService';
import type { ProgressFn } from './CloudService';
import { FEATURES, creditCost } from '../../supabase/functions/_shared/pricing';

export const MAX_DURATION_S = FEATURES.motion_transfer.maxUnits;

/** Credits for copying the movement of a video this long. */
export function transferCost(seconds: number): number {
  return creditCost('motion_transfer', Math.min(seconds, MAX_DURATION_S));
}

const invalid = (rejectionReason: string): VideoValidationResult =>
  ({ valid: false, duration: 0, frameCount: 0, warnings: [], estimatedQuality: 0, rejectionReason });

class VideoTransferService {
  async validateVideo(filePath: string): Promise<VideoValidationResult> {
    const raw = await window.electronAPI?.validateTransferVideo(filePath);
    if (!raw) return invalid('Reading videos needs the desktop app');
    if (!raw.success) return invalid(raw.error ?? 'This video could not be read');
    return {
      valid: raw.valid ?? false,
      duration: raw.duration ?? 0,
      frameCount: raw.frameCount ?? 0,
      warnings: raw.warnings ?? [],
      estimatedQuality: raw.estimatedQuality ?? 0,
      rejectionReason: raw.rejectionReason,
    };
  }

  /** Copies the movement in the video onto the panel's character. Returns an MP4 data URL. */
  transfer(imageData: string, videoPath: string, prompt: string, onProgress?: ProgressFn): Promise<string> {
    return runCloudMedia('cloud-motion-transfer', (api) => api.cloudMotionTransfer({ imageData, videoPath, prompt }), onProgress);
  }
}

export const videoTransferService = new VideoTransferService();
