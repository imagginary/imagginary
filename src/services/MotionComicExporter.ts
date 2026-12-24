import { Panel } from '../types';

export interface MotionComicExportResult {
  success: boolean;
  outputPath?: string;
  message: string;
  error?: string;
}

export class MotionComicExporter {
  async export(
    panels: Panel[],
    onProgress?: (pct: number) => void,
  ): Promise<MotionComicExportResult> {
    const eligible = panels.filter(
      (p) => p.lipSyncPath || p.motionClipPath || p.generatedImagePath || p.generatedImageData,
    );

    if (eligible.length === 0) {
      return {
        success: false,
        message: 'No panels with images or motion clips to export',
        error: 'Generate at least one panel image before exporting',
      };
    }

    const electronAPI = window.electronAPI;

    if (!electronAPI?.exportMotionComic) {
      return {
        success: false,
        message: 'Electron API not available',
        error: 'Running outside of Electron or preload not loaded',
      };
    }

    const dialogResult = await electronAPI.showExportDialog({
      title: 'Export Motion Comic',
      defaultPath: 'motion-comic.mp4',
      filters: [
        { name: 'Video', extensions: ['mp4'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (dialogResult.canceled || !dialogResult.filePath) {
      return { success: false, message: 'Export cancelled' };
    }

    const outputPath = dialogResult.filePath;

    // Register progress listener before invoking (events fire during invoke)
    let cleanup: (() => void) | undefined;
    if (onProgress) {
      cleanup = electronAPI.onMotionComicProgress(onProgress);
    }

    try {
      const payload = {
        panels: eligible.map((p) => ({
          motionClipPath: p.lipSyncPath ?? p.motionClipPath ?? null,
          clipHasVoice: !!p.lipSyncPath,
          voicePath: p.voicePath ?? null,
          imagePath: p.generatedImagePath ?? null,
          imageData: p.generatedImageData ?? null,
          duration: p.duration,
          mood: p.mood ?? null,
        })),
        outputPath,
      };

      const result = await electronAPI.exportMotionComic(payload);

      if (result.success && result.outputPath) {
        electronAPI.openFolder(result.outputPath);
      }

      return { success: result.success, outputPath: result.outputPath, error: result.error, message: result.success ? 'Motion comic exported' : 'Export failed' };
    } finally {
      cleanup?.();
    }
  }
}

export const motionComicExporter = new MotionComicExporter();
