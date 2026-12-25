const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Preload runs in sandboxed context — no Node.js core modules.
// All file/OS operations are delegated to the main process via IPC.

contextBridge.exposeInMainWorld('electronAPI', {
  // Project persistence
  saveProject: (projectData, filePath) => ipcRenderer.invoke('save-project', projectData, filePath),
  loadProject: (filePath) => ipcRenderer.invoke('load-project', filePath),
  keepUnsaved: (projectData) => ipcRenderer.invoke('unsaved-keep', projectData),
  loadUnsaved: () => ipcRenderer.invoke('unsaved-load'),
  clearUnsaved: () => ipcRenderer.invoke('unsaved-clear'),
  /** The window is about to close: `keep` stores the work, then it closes. */
  onKeepWork: (keep) => {
    const handler = () => { Promise.resolve().then(keep).catch(() => {}).then(() => ipcRenderer.send('work-kept')); };
    ipcRenderer.on('keep-work', handler);
    return () => ipcRenderer.removeListener('keep-work', handler);
  },
  showSaveDialog: (options) => ipcRenderer.invoke('show-save-dialog', options),
  showOpenDialog: (options) => ipcRenderer.invoke('show-open-dialog', options),
  showExportDialog: (options) => ipcRenderer.invoke('show-export-dialog', options),

  // Image operations
  exportImage: (base64, filePath) => ipcRenderer.invoke('export-image', base64, filePath),
  exportAudio: (sourcePath) => ipcRenderer.invoke('export-audio', sourcePath),
  saveImage: (base64Data, fileName) => ipcRenderer.invoke('save-image', base64Data, fileName),
  readImage: (filePath) => ipcRenderer.invoke('read-image', filePath),

  // Real path of a file the user picked or dropped ('' for anything else). Electron no longer
  // puts a path on File objects. The main process is told, so it may read this file.
  getPathForFile: (file) => {
    let p = '';
    try { p = webUtils.getPathForFile(file); } catch { /* not a file from the user */ }
    if (p) ipcRenderer.sendSync('approve-user-file', p);
    return p;
  },

  // Video operations
  saveVideo: (base64Data, fileName) => ipcRenderer.invoke('save-video', base64Data, fileName),

  // Production Pack exports (Studio tier)
  exportPDF: (base64Data) => ipcRenderer.invoke('export-pdf', base64Data),
  exportFCPXML: (xmlString) => ipcRenderer.invoke('export-fcpxml', xmlString),

  // Animatic export
  exportAnimatic: (panelList, outputPath) => ipcRenderer.invoke('export-animatic', panelList, outputPath),
  onAnimaticProgress: (callback) => {
    const handler = (_event, percent) => callback(percent);
    ipcRenderer.on('animatic-progress', handler);
    return () => ipcRenderer.removeListener('animatic-progress', handler);
  },

  // Motion Comic export (Phase 6D)
  exportMotionComic: (payload) => ipcRenderer.invoke('export-motion-comic', payload),
  onMotionComicProgress: (cb) => {
    const handler = (_event, pct) => cb(pct);
    ipcRenderer.on('motion-comic-progress', handler);
    return () => ipcRenderer.removeListener('motion-comic-progress', handler);
  },

  // Phase 6B — Pose Engine
  checkControlnetOpenpose: () => ipcRenderer.invoke('check-controlnet-openpose'),
  downloadControlnetOpenpose: () => ipcRenderer.invoke('download-controlnet-openpose'),
  onControlnetDownloadProgress: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('controlnet-download-progress', handler);
    return () => ipcRenderer.removeListener('controlnet-download-progress', handler);
  },

  // ComfyUI integration
  deleteComfyInputFile: (filename) => ipcRenderer.invoke('delete-comfy-input-file', filename),

  // App info
  getAppDataPath: () => ipcRenderer.invoke('get-app-data-path'),
  openFolder: (folderPath) => ipcRenderer.invoke('open-folder', folderPath),

  // Drawing on this computer: set up in the background
  getLocalSetup: () => ipcRenderer.invoke('get-local-setup'),
  startLocalSetup: () => ipcRenderer.invoke('start-local-setup'),
  stopLocalSetup: () => ipcRenderer.invoke('stop-local-setup'),
  onLocalSetup: (cb) => {
    const handler = (_event, state) => cb(state);
    ipcRenderer.on('local-setup', handler);
    return () => ipcRenderer.removeListener('local-setup', handler);
  },
  // Age: the cloud is for adults only
  isAdultConfirmed: () => ipcRenderer.invoke('is-adult-confirmed'),
  confirmAdult: () => ipcRenderer.invoke('confirm-adult'),
  // A new version, fetched in the background
  getReadyUpdate: () => ipcRenderer.invoke('get-ready-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onUpdateReady: (cb) => {
    const handler = (_event, version) => cb(version);
    ipcRenderer.on('update-ready', handler);
    return () => ipcRenderer.removeListener('update-ready', handler);
  },
  // Pro model (RealVisXL V4.0) download
  downloadProModel: () => ipcRenderer.invoke('download-pro-model'),
  onProModelProgress: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('pro-model-progress', handler);
    return () => ipcRenderer.removeListener('pro-model-progress', handler);
  },

  // AbsoluteReality model download
  downloadAbsoluteReality: () => ipcRenderer.invoke('download-absolute-reality'),
  onAbsoluteRealityProgress: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('absolute-reality-progress', handler);
    return () => ipcRenderer.removeListener('absolute-reality-progress', handler);
  },

  // Service health checks — proxied through main process to bypass renderer CSP/CORS
  checkOllama: () => ipcRenderer.invoke('check-ollama'),
  // Returns { models: string[] } — proxied for the same CSP reason as checkOllama
  ollamaListModels: () => ipcRenderer.invoke('ollama-list-models'),
  checkComfyUI: () => ipcRenderer.invoke('check-comfyui'),
  getComfyUIProxyPort: () => ipcRenderer.invoke('get-comfyui-proxy-port'),

  // System info
  getSystemMemory: () => ipcRenderer.invoke('get-system-memory'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // Phase 6C — Motion Library
  getMotionLibraryIndex: () => ipcRenderer.invoke('get-motion-library-index'),
  getMotionClipSequence: (clipId) => ipcRenderer.invoke('get-motion-clip-sequence', clipId),

  // Phase 6E — Video Transfer (Pro+)
  validateTransferVideo: (filePath) => ipcRenderer.invoke('validate-transfer-video', filePath),
  analyzeVideoMotion: (params) => ipcRenderer.invoke('analyze-video-motion', params),

  // Credits — kept by the server; this is the last known balance
  getCredits: () => ipcRenderer.invoke('get-credits'),
  onCreditsChanged: (cb) => {
    const handler = (_event, credits) => cb(credits);
    ipcRenderer.on('credits-changed', handler);
    return () => ipcRenderer.removeListener('credits-changed', handler);
  },

  // License / Dodo Payments
  validateLicense: (key) => ipcRenderer.invoke('validate-license', key),
  getLicense: () => ipcRenderer.invoke('get-license'),
  clearLicense: () => ipcRenderer.invoke('clear-license'),
  openCheckout: (item) => ipcRenderer.invoke('open-checkout', { item }),
  openCustomerPortal: () => ipcRenderer.invoke('open-customer-portal'),
  redeemTopup: (code) => ipcRenderer.invoke('redeem-topup', { code }),

  // Voices
  checkVoiceEngine: () => ipcRenderer.invoke('check-voice-engine'),
  getVoiceLibrary: () => ipcRenderer.invoke('get-voice-library'),
  generateVoice: (params) => ipcRenderer.invoke('generate-voice', params),
  installVoiceEngine: () => ipcRenderer.invoke('install-voice-engine'),
  cloneVoice: (params) => ipcRenderer.invoke('clone-voice', params),
  generateClonedVoice: (params) => ipcRenderer.invoke('generate-cloned-voice', params),
  checkVoiceCloneProviders: () => ipcRenderer.invoke('check-voice-clone-providers'),
  saveElevenLabsKey: (params) => ipcRenderer.invoke('save-elevenlabs-key', params),
  getCustomVoices: () => ipcRenderer.invoke('get-custom-voices'),
  saveCustomVoice: (params) => ipcRenderer.invoke('save-custom-voice', params),
  deleteCustomVoice: (params) => ipcRenderer.invoke('delete-custom-voice', params),
  getEdgeTtsVoices: () => ipcRenderer.invoke('get-edge-tts-voices'),
  previewVoice: (params) => ipcRenderer.invoke('preview-voice', params),
  readFileAsBase64: (filePath) => ipcRenderer.invoke('read-file-as-base64', filePath),
  deleteFile: (filePath) => ipcRenderer.invoke('delete-file', filePath),
  exportPanelWithVoice: (params) => ipcRenderer.invoke('export-panel-with-voice', params),
  onSharedStudioJoin: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('shared-studio-join', handler);
    return () => ipcRenderer.removeListener('shared-studio-join', handler);
  },
  onVoiceProgress: (cb) => {
    const handler = (_event, pct) => cb(pct);
    ipcRenderer.on('voice-progress', handler);
    return () => ipcRenderer.removeListener('voice-progress', handler);
  },
  onInstallProgress: (cb) => {
    const handler = (_event, msg) => cb(msg);
    ipcRenderer.on('install-progress', handler);
    return () => ipcRenderer.removeListener('install-progress', handler);
  },

  // Cloud features — run on the Imagginary backend, which holds the provider keys
  cloudPanel:          (params) => ipcRenderer.invoke('cloud-panel', params),
  cloudCharacterPanel: (params) => ipcRenderer.invoke('cloud-character-panel', params),
  cloudBestPanel:      (params) => ipcRenderer.invoke('cloud-best-panel', params),
  cloudInpaint:        (params) => ipcRenderer.invoke('cloud-inpaint', params),
  cloudPose:           (params) => ipcRenderer.invoke('cloud-pose', params),
  cloudMotion:         (params) => ipcRenderer.invoke('cloud-motion', params),
  cloudMotionTransfer: (params) => ipcRenderer.invoke('cloud-motion-transfer', params),
  cloudLipSync:        (params) => ipcRenderer.invoke('cloud-lipsync', params),
  cloudParse:          (params) => ipcRenderer.invoke('cloud-parse', params),
  cancelCloud:         () => ipcRenderer.send('cancel-cloud'),
  falVeo:              (params) => ipcRenderer.invoke('fal-veo', params),
  saveVeoKey:          (params) => ipcRenderer.invoke('save-veo-key', params),
  checkVeoKey:         () => ipcRenderer.invoke('check-veo-key'),
  interruptComfyUI:    () => ipcRenderer.invoke('interrupt-comfyui'),
  onCloudProgress: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('cloud-progress', handler);
    return () => ipcRenderer.removeListener('cloud-progress', handler);
  },

  // Style training (Studio)
  startStyleTraining:    (params) => ipcRenderer.invoke('start-style-training', params),
  pollStyleTraining:     (params) => ipcRenderer.invoke('poll-style-training', params),
  saveStyleFile:         (params) => ipcRenderer.invoke('save-style-file', params),
  getCustomStyles:       ()       => ipcRenderer.invoke('get-custom-styles'),
  saveCustomStyle:       (params) => ipcRenderer.invoke('save-custom-style', params),
  deleteCustomStyle:     (params) => ipcRenderer.invoke('delete-custom-style', params),

  // Platform (safe to read in preload)
  platform: process.platform,
});
