/**
 * The bridge between the screens and the main process (public/preload.js).
 * Every method here must exist there: tests/bridge.test.mjs compares the two.
 */
import type { License, MotionClip, Project, StyleProfile } from './index';
import type { VoiceProfile, EdgeVoice } from '../services/VoiceService';

type Result<T = unknown> = Promise<{ success: boolean; error?: string; code?: string } & Partial<T>>;
type Unsubscribe = () => void;
type DownloadProgress = { pct: number; downloaded: number; total: number };

export interface CloudProgress { handler: string; pct: number; msg: string }

export interface Credits {
  subscriptionCredits: number;
  topUpCredits: number;
  nextCreditAt?: number | null;
  loraRunsUsed?: number;
  loraRunsLimit?: number;
}

export type CheckoutItem = 'pro' | 'studio' | 'pro_annual' | 'studio_annual' | 'starter' | 'standard' | 'power';

export interface AnimaticPanel {
  imagePath: string | null;
  imageData: string | null;
  duration: number;
  voicePath?: string | null;
}

export interface MotionComicPanel extends AnimaticPanel {
  motionClipPath: string | null;
  /** A lip sync clip already contains the panel's voice line. */
  clipHasVoice: boolean;
  mood: string | null;
}

/** Must match GenerationStatus on the server, except 'reserved', which is never sent. */
type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

/** Where the setup for drawing on this computer stands. Made by public/localSetup.mjs. */
export interface LocalSetupState {
  /** `off`: the app does not manage it. `needed`: parts are missing and nobody asked for them yet. */
  phase: 'off' | 'working' | 'ready' | 'needed' | 'failed';
  /** 1 to 3 while working, otherwise 0. */
  step: number;
  message: string;
  percent: number | null;
  error: string | null;
  /** Missing parts are being downloaded, or were when it failed. */
  download: boolean;
  /** This computer has a graphics card the engine can use, for which there is more to download. */
  card: boolean;
  /** The part for the graphics card, for an engine that was installed without it. */
  faster: 'loading' | 'ready' | null;
}

export interface ElectronAPI {
  // Projects
  saveProject: (data: Project, filePath: string) => Result;
  loadProject: (filePath: string) => Result<{ data: Project }>;
  /** One copy of a project that has no file yet. It comes back at the next start. */
  keepUnsaved: (data: Project) => Result;
  loadUnsaved: () => Promise<Project | null>;
  clearUnsaved: () => Result;
  onKeepWork: (keep: () => Promise<void>) => Unsubscribe;
  showSaveDialog: (opts: object) => Promise<{ canceled: boolean; filePath?: string }>;
  showOpenDialog: (opts: object) => Promise<{ canceled: boolean; filePaths: string[] }>;
  showExportDialog: (opts: object) => Promise<{ canceled: boolean; filePath?: string }>;

  // Files
  saveImage: (base64: string, fileName: string) => Result<{ filePath: string }>;
  exportImage: (base64: string, filePath: string) => Result;
  /** Asks where to save, then copies a voice file there. `canceled` when the user closed the dialog. */
  exportAudio: (sourcePath: string) => Result<{ canceled: boolean }>;
  readImage: (filePath: string) => Result<{ data: string }>;
  saveVideo: (base64: string, fileName: string) => Result<{ filePath: string }>;
  readFileAsBase64: (filePath: string) => Promise<string | null>;
  deleteFile: (filePath: string) => Result;
  getPathForFile: (file: File) => string;
  getAppDataPath: () => Promise<string>;
  openFolder: (path: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;

  // Exports
  exportPDF: (base64Data: string) => Result<{ canceled: boolean; filePath: string }>;
  exportFCPXML: (xml: string) => Result<{ canceled: boolean; filePath: string }>;
  exportAnimatic: (panels: AnimaticPanel[], outputPath: string) => Result<{ outputPath: string }>;
  onAnimaticProgress: (cb: (pct: number) => void) => Unsubscribe;
  exportMotionComic: (payload: { panels: MotionComicPanel[]; outputPath: string }) => Result<{ outputPath: string }>;
  onMotionComicProgress: (cb: (pct: number) => void) => Unsubscribe;
  exportPanelWithVoice: (params: { imagePath: string; voicePath: string; outputPath: string }) => Result;

  // Local engines
  getLocalSetup: () => Promise<LocalSetupState>;
  startLocalSetup: () => Result;
  stopLocalSetup: () => Result;
  onLocalSetup: (cb: (state: LocalSetupState) => void) => Unsubscribe;
  /** The cloud services are for adults only. */
  isAdultConfirmed: () => Promise<boolean>;
  confirmAdult: () => Promise<boolean>;
  /** The new version that only needs a restart, or null. */
  getReadyUpdate: () => Promise<string | null>;
  installUpdate: () => Promise<boolean>;
  onUpdateReady: (cb: (version: string) => void) => Unsubscribe;
  checkOllama: () => Promise<{ connected: boolean }>;
  ollamaListModels: () => Promise<{ models: string[] }>;
  checkComfyUI: () => Promise<{ connected: boolean }>;
  getComfyUIProxyPort: () => Promise<number | null>;
  interruptComfyUI: () => Result;
  deleteComfyInputFile: (filename: string) => Result;
  getSystemMemory: () => Promise<{ totalMem: number; freeMem: number; totalGB: number; isAppleSilicon: boolean; speedCategory: 'slow' | 'medium' | 'fast' }>;
  downloadProModel: () => Result<{ cached: boolean }>;
  onProModelProgress: (cb: (data: DownloadProgress) => void) => Unsubscribe;
  downloadAbsoluteReality: () => Result<{ cached: boolean }>;
  onAbsoluteRealityProgress: (cb: (data: DownloadProgress) => void) => Unsubscribe;
  checkControlnetOpenpose: () => Promise<{ installed: boolean }>;
  downloadControlnetOpenpose: () => Result<{ alreadyInstalled: boolean }>;
  onControlnetDownloadProgress: (cb: (data: { pct: number; mb: string }) => void) => Unsubscribe;

  // Motion library and reference videos
  getMotionLibraryIndex: () => Result<{ clips: MotionClip[] }>;
  getMotionClipSequence: (clipId: string) => Result<{ sequence: import('../data/PoseVocabulary').PoseKeyframe[] }>;
  validateTransferVideo: (filePath: string) => Result<{ valid: boolean; duration: number; frameCount: number; warnings: string[]; estimatedQuality: number; rejectionReason: string }>;

  // Licence and credits
  getCredits: () => Promise<Credits>;
  onCreditsChanged: (cb: (credits: Credits) => void) => Unsubscribe;
  validateLicense: (key: string) => Promise<{ valid: boolean; rejected?: boolean; tier?: License['tier']; email?: string; error?: string }>;
  getLicense: () => Promise<License | null>;
  clearLicense: () => Result;
  openCheckout: (item: CheckoutItem) => Result;
  openCustomerPortal: () => Result;
  redeemTopup: (code: string) => Result<{ credits: number }>;

  // Voices
  checkVoiceEngine: () => Promise<{ available: boolean; online: boolean; version: string | null; needsUpdate: boolean }>;
  installVoiceEngine: () => Result;
  onInstallProgress: (cb: (msg: string) => void) => Unsubscribe;
  getVoiceLibrary: () => Result<{ voices: VoiceProfile[] }>;
  getEdgeTtsVoices: () => Promise<EdgeVoice[]>;
  generateVoice: (params: { text: string; edgeVoice: string; gender?: string }) => Result<{ wavPath: string; engine: string }>;
  previewVoice: (params: { edgeVoice: string; gender?: string }) => Result<{ previewPath: string; engine: string }>;
  onVoiceProgress: (cb: (pct: number) => void) => Unsubscribe;
  checkVoiceCloneProviders: () => Promise<{ cartesia: boolean; elevenlabs: boolean; preferred: 'cartesia' | 'elevenlabs' | null }>;
  cloneVoice: (params: { audioSamplePath: string; name: string; language?: string }) => Result<{ voiceId: string; name: string; provider: 'cartesia' | 'elevenlabs' }>;
  generateClonedVoice: (params: { text: string; voiceId: string; provider: string; language?: string }) => Result<{ audioPath: string }>;
  saveElevenLabsKey: (params: { key: string }) => Result;
  getCustomVoices: () => Result<{ voices: VoiceProfile[] }>;
  saveCustomVoice: (params: { voice: VoiceProfile }) => Result;
  deleteCustomVoice: (params: { voiceId: string }) => Result;

  // Cloud features (Pro and Studio)
  cloudPanel: (params: { prompt: string; width: number; height: number; loraUrl?: string; loraScale?: number }) => Result<{ base64: string }>;
  cloudBestPanel: (params: { prompt: string; width: number; height: number; references: string[]; earlier: { image: string; samePlace: boolean }[] }) => Result<{ base64: string }>;
  cloudCharacterPanel: (params: { prompt: string; width: number; height: number; references: string[]; scene?: string; earlier?: { image: string; samePlace: boolean }[] }) => Result<{ base64: string }>;
  cloudInpaint: (params: { imageData: string; markedData: string; prompt: string }) => Result<{ base64: string }>;
  cloudPose: (params: { imageData: string; poseImageData: string; prompt: string; people?: number }) => Result<{ base64: string }>;
  cloudMotion: (params: { imageData: string; prompt: string; premium?: boolean }) => Result<{ base64: string }>;
  cloudMotionTransfer: (params: { imageData: string; videoPath: string; prompt?: string }) => Result<{ base64: string }>;
  cloudLipSync: (params: { imageData: string; audioPath: string; prompt?: string }) => Result<{ base64: string }>;
  cloudParse: (params: { kind: 'shot' | 'screenplay'; systemPrompt: string; text: string }) => Result<{ content: string }>;
  analyzeVideoMotion: (params: { videoPath: string }) => Result<{ motionDescription: string }>;
  cancelCloud: () => void;
  onCloudProgress: (cb: (data: CloudProgress) => void) => Unsubscribe;

  // Veo, on the user's own Fal.ai key
  falVeo: (params: { imageData: string; prompt: string }) => Result<{ base64: string }>;
  saveVeoKey: (params: { key: string }) => Result;
  checkVeoKey: () => Promise<{ configured: boolean }>;

  // Style training (Studio)
  startStyleTraining: (params: { imagePaths: string[]; triggerWord: string }) => Result<{ generationId: string }>;
  pollStyleTraining: (params: { generationId: string }) => Result<{ status: JobStatus; loraUrl: string | null; trainingError: string | null }>;
  saveStyleFile: (params: { loraUrl: string; name: string }) => Result<{ loraPath: string }>;
  getCustomStyles: () => Result<{ styles: StyleProfile[] }>;
  saveCustomStyle: (params: { style: StyleProfile }) => Result;
  deleteCustomStyle: (params: { styleId: string }) => Result;

  // Shared Studio
  onSharedStudioJoin: (cb: (data: { projectId: string; supabaseUrl?: string }) => void) => Unsubscribe;

  platform: string;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
