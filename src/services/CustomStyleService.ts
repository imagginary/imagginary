import { StyleProfile } from '../types';
import { STYLE_VAULT } from '../data/StyleVault';
import { comfyUIService } from './ComfyUIService';

const POLL_MS = 15_000;
const MAX_TRAINING_MS = 3 * 60 * 60 * 1000;

class CustomStyleService {
  /** Trainings being followed right now, so two screens never follow the same one twice. */
  private watching = new Map<string, Promise<StyleProfile>>();

  private customStyles: StyleProfile[] = [];
  private loaded = false;

  async load(): Promise<void> {
    if (!window.electronAPI?.getCustomStyles) return;
    try {
      const result = await window.electronAPI.getCustomStyles();
      if (result?.success) {
        this.customStyles = result.styles ?? [];
        this.loaded = true;
      } else {
        // IPC returned but reported failure — do not mark as loaded so callers
        // can distinguish "not yet loaded" from "loaded successfully"
        console.warn('[CustomStyleService] getCustomStyles returned failure:', result);
      }
    } catch (err) {
      // Not running in Electron (tests / storybook), or IPC threw — stay empty
      console.warn('[CustomStyleService] Failed to load custom styles:', err);
    }
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  getAllStyles(): StyleProfile[] {
    return [...STYLE_VAULT, ...this.customStyles];
  }

  getCustomStyles(): StyleProfile[] {
    return [...this.customStyles];
  }

  getStyleById(id: string): StyleProfile | undefined {
    return this.getAllStyles().find((s) => s.id === id);
  }

  async saveCustomStyle(style: StyleProfile): Promise<void> {
    const result = await window.electronAPI?.saveCustomStyle?.({ style });
    if (!result?.success) {
      throw new Error(`Failed to save custom style "${style.id}": ${result?.error ?? 'unknown error'}`);
    }
    // Update in-memory state only after a confirmed successful write
    this.customStyles = [
      ...this.customStyles.filter((s) => s.id !== style.id),
      style,
    ];
  }

  /** Follows a training until it ends and saves the outcome. Safe to call again after a restart. */
  watchTraining(style: StyleProfile, onMinute?: (minutes: number) => void): Promise<StyleProfile> {
    const job = style.trainingJobId;
    if (!job || style.trainingStatus !== 'training') return Promise.resolve(style);
    let watch = this.watching.get(job);
    if (!watch) {
      watch = this.followTraining(style, job, onMinute).finally(() => this.watching.delete(job));
      this.watching.set(job, watch);
    }
    return watch;
  }

  private async followTraining(style: StyleProfile, job: string, onMinute?: (minutes: number) => void): Promise<StyleProfile> {
    const started = style.trainedAt ?? Date.now();
    for (;;) {
      const result = await window.electronAPI?.pollStyleTraining?.({ generationId: job }).catch(() => null);
      if (result?.success && result.status === 'succeeded' && result.loraUrl) {
        const done = await this.finishTraining({ ...style, trainingStatus: 'complete', loraUrl: result.loraUrl });
        // The cloud loads the style from its address. The local copy is only a backup of over 200 MB, so nobody waits for it.
        void this.keepCopy(done).catch((err) => console.warn('[styles] no local copy of the style:', err));
        return done;
      }
      const gone = result && !result.success && (result.code === 'not_found' || result.code === 'bad_request');
      if (gone || (result?.success && (result.status === 'failed' || result.status === 'canceled')) || Date.now() - started > MAX_TRAINING_MS) {
        await this.finishTraining({ ...style, trainingStatus: 'failed' });
        throw new Error(result?.trainingError ?? 'The training did not finish. Your credits were returned.');
      }
      onMinute?.(Math.round((Date.now() - started) / 60_000));
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  private async keepCopy(style: StyleProfile): Promise<void> {
    const file = await window.electronAPI?.saveStyleFile?.({ loraUrl: style.loraUrl!, name: style.loraName ?? style.id });
    const current = this.customStyles.find((s) => s.id === style.id);
    if (file?.success && current) await this.saveCustomStyle({ ...current, loraPath: file.loraPath });
  }

  private async finishTraining(style: StyleProfile): Promise<StyleProfile> {
    // The user may have deleted the style while it was training.
    if (this.customStyles.some((s) => s.id === style.id)) await this.saveCustomStyle(style);
    return style;
  }

  async deleteCustomStyle(styleId: string): Promise<void> {
    const result = await window.electronAPI?.deleteCustomStyle?.({ styleId });
    if (!result?.success) {
      throw new Error(`Failed to delete custom style "${styleId}": ${result?.error ?? 'unknown error'}`);
    }
    // Update in-memory state only after a confirmed successful deletion
    this.customStyles = this.customStyles.filter((s) => s.id !== styleId);
    // Invalidate so the deleted LoRA doesn't appear in stale cache during this session
    comfyUIService.invalidateLoraCache();
  }

}

export const customStyleService = new CustomStyleService();
