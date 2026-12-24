import type { ElectronAPI } from '../types/electron';

export type ProgressFn = (pct: number, message: string) => void;

/** An error from a cloud feature. `code` says why, e.g. "no_credits" or "canceled". */
export class CloudFeatureError extends Error {
  constructor(message: string, readonly code: string = 'failed') {
    super(message);
    this.name = 'CloudFeatureError';
  }
}

/** True when the user stopped the job themself, so no error should be shown. */
export function isCanceled(err: unknown): boolean {
  return err instanceof CloudFeatureError && err.code === 'canceled';
}

type CloudResult = { success: boolean; error?: string; code?: string };

/** Runs one cloud job, passes its progress on, and turns a failed result into an error. */
export async function runCloud<T extends CloudResult>(
  handler: string,
  start: (api: ElectronAPI) => Promise<T>,
  onProgress?: ProgressFn,
): Promise<T> {
  const api = window.electronAPI;
  if (!api) throw new CloudFeatureError('Cloud features need the desktop app', 'unavailable');
  const stop = onProgress
    ? api.onCloudProgress((data) => { if (data.handler === handler) onProgress(data.pct, data.msg); })
    : undefined;
  try {
    const result = await start(api);
    if (!result?.success) throw new CloudFeatureError(result?.error ?? 'The cloud job failed. Please try again.', result?.code);
    return result;
  } finally {
    stop?.();
  }
}

/** Same, for jobs that return a picture or a clip as a data URL. */
export async function runCloudMedia(
  handler: string,
  start: (api: ElectronAPI) => Promise<CloudResult & { base64?: string }>,
  onProgress?: ProgressFn,
): Promise<string> {
  const { base64 } = await runCloud(handler, start, onProgress);
  if (!base64) throw new CloudFeatureError('The cloud returned an empty file. Please try again.');
  return base64;
}
