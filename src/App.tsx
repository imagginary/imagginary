import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import TitleBar from './components/TitleBar';
import ScriptReader from './components/ScriptReader';
import StylePicker from './components/StylePicker';
import WelcomeFlow, { WelcomeCompleteParams } from './components/WelcomeFlow';
import PanelList from './components/PanelList';
import PanelViewer from './components/PanelViewer';
import PoseEditor from './components/PoseEditor';
import MotionLibrary from './components/MotionLibrary';
import VideoTransfer from './components/VideoTransfer';
import VoiceStudio from './components/VoiceStudio';
import ActivateLicense from './components/ActivateLicense';
import SettingsModal from './components/SettingsModal';
import LocalSetupBar from './components/LocalSetupBar';
import AgeDialog from './components/AgeDialog';
import LocalQuestionDialog from './components/LocalQuestionDialog';
import ContentRulesModal from './components/ContentRulesModal';
import PrivacyModal from './components/PrivacyModal';
import UpdateBar from './components/UpdateBar';
import { useLocalSetup } from './hooks/useLocalSetup';
import { fasterDrawing, localDrawing } from './services/localDrawing';
import SharedStudioPanel from './components/SharedStudioPanel';
import ShareProjectModal from './components/ShareProjectModal';
import SharedStudioOnboarding from './components/SharedStudioOnboarding';
import LoRATrainer from './components/LoRATrainer';
import { sharedStudioService, SharedStudioEvent, SharedStudioConnectionStatus } from './services/SharedStudioService';
import { missingPictures } from './services/sharedProject';
import OpenInvite, { WaitingForTeam } from './components/OpenInvite';
import ShotInput, { ShotConstraints } from './components/ShotInput';
import CharacterLibrary from './components/CharacterLibrary';
import RightSidebar from './components/RightSidebar';
import { licenseService } from './services/LicenseService';
import { isCanceled } from './services/CloudService';
import { audioSeconds, clipSeconds } from './services/LipSyncService';
import { useCredits } from './hooks/useCredits';
import { getTier, TIER_COLORS } from './utils/tierColors';
import { telemetryService } from './services/TelemetryService';
import { settingsService } from './services/SettingsService';
import { ollamaService } from './services/OllamaService';
import { comfyUIService } from './services/ComfyUIService';
import type { MotionEngine } from './services/ComfyUIService';
import { keptSettings, ownSettings } from './services/shotText';
import type { OwnSettings } from './services/shotText';
import { characterLibraryService } from './services/CharacterLibraryService';
import { animaticExporter } from './services/AnimaticExporter';
import { productionExporter } from './services/ProductionExporter';
import { motionComicExporter } from './services/MotionComicExporter';
import { customStyleService } from './services/CustomStyleService';
import { poseEngineService } from './services/PoseEngineService';
import {
  Project,
  Panel,
  PanelRevision,
  Character,
  ScriptShot,
  ServiceStatus,
  GenerationProgress,
  CharacterGenerationProgress,
  StyleProfile,
  License,
  StructuredPrompt,
} from './types';
import {
  STYLE_CINEMATIC_FILM,
  STYLE_VAULT,
} from './data/StyleVault';
import { getAspectRatio, safeGetAspectRatio, DEFAULT_ASPECT_RATIO_ID } from './data/AspectRatios';
import UnsavedDialog from './components/UnsavedDialog';
import { outOfCredits } from './data/ContentRules';
import { createEmptyPanel, isUntouchedPanel } from './utils/panels';
import { earlierPanels } from './services/sameScene';

const DEFAULT_STYLE: StyleProfile = STYLE_CINEMATIC_FILM;

/** Patch a pre-Phase-8 StyleProfile that lacks id/negativePrompt/tier. */
function migrateStyleProfile(style: Partial<StyleProfile> & { name: string; promptSuffix: string }): StyleProfile {
  if (style.id) return style as StyleProfile; // already a full vault entry
  // Match by promptSuffix (more stable than name across renames)
  const match = STYLE_VAULT.find((s) => s.promptSuffix === style.promptSuffix);
  if (match) return match;
  // Unknown legacy style — wrap it with safe defaults
  const slug = style.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return {
    id: `legacy-${slug}`,
    name: style.name,
    description: style.name,
    loraName: style.loraName ?? null,
    promptSuffix: style.promptSuffix,
    negativePrompt: '',
    tier: 'community',
    previewImageUrl: null,
  };
}

function createEmptyProject(title = 'Untitled Project'): Project {
  return {
    id: `proj_${Date.now()}`,
    title,
    panels: [],
    characters: [],
    style: DEFAULT_STYLE,
    aspectRatioId: DEFAULT_ASPECT_RATIO_ID,
    filePath: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

// Computed once at module load — both constants share the same panel id so
// initial project state and initial activePanelId are always in sync.
const _initialPanel = createEmptyPanel(0);
const INITIAL_PROJECT: Project = { ...createEmptyProject(), panels: [_initialPanel] };
const INITIAL_PANEL_ID: string = _initialPanel.id;

export default function App() {
  const [project, setProject] = useState<Project>(INITIAL_PROJECT);
  const [activePanelId, setActivePanelId] = useState<string | null>(INITIAL_PANEL_ID);
  const [shotInput, setShotInput] = useState('');
  const [shotConstraints, setShotConstraints] = useState<ShotConstraints>({ shotType: '', angle: '', mood: '' });
  const [serviceStatus, setServiceStatus] = useState<ServiceStatus>({
    comfyui: 'checking',
    ollama: 'checking',
  });
  const [progress, setProgress] = useState<GenerationProgress | null>(null);
  const [charProgress, setCharProgress] = useState<CharacterGenerationProgress | null>(null);
  const [wanModelAvailable, setWanModelAvailable] = useState<boolean | null>(null);
  const [wanModelWarning, setWanModelWarning] = useState<string | undefined>(undefined);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [isExportingMotionComic, setIsExportingMotionComic] = useState(false);
  const [motionComicProgress, setMotionComicProgress] = useState(0);
  const [exportError, setExportError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cloudToast, setCloudToast] = useState<string | null>(null);
  const [removed, setRemoved] = useState<{ projectId: string; text: string; putBack: () => void } | null>(null);
  // Phase 6B — Pose Engine
  const [showPoseEditor, setShowPoseEditor] = useState(false);
  const [isPoseGenerating, setIsPoseGenerating] = useState(false);
  const [poseNeedsModel, setPoseNeedsModel] = useState(false);
  // Phase 6C — Motion Library
  const [showMotionLibrary, setShowMotionLibrary] = useState(false);
  // Phase 6E — Video Transfer
  const [showVideoTransfer, setShowVideoTransfer] = useState(false);
  // Phase 15 — Voice Studio
  const [showVoiceStudio, setShowVoiceStudio] = useState(false);
  // Keyed by panelId so the lock survives VoiceStudio modal unmount/remount
  const [voiceGenerationState, setVoiceGenerationState] = useState<Map<string, 'idle' | 'generating'>>(new Map());
  const isVoiceGenerating = (panelId: string) => voiceGenerationState.get(panelId) === 'generating';
  const setVoiceGenerating = (panelId: string, state: 'idle' | 'generating') =>
    setVoiceGenerationState((prev) => { const next = new Map(prev); next.set(panelId, state); return next; });
  // Legacy scalar kept for isPanelGenerating compatibility — derived from map
  const voiceGeneratingPanelId = Array.from(voiceGenerationState.entries()).find(([, v]) => v === 'generating')?.[0] ?? null;
  const [showWelcome, setShowWelcome] = useState(() => !localStorage.getItem('imagginary_onboarded'));
  const [welcomeDismissible, setWelcomeDismissible] = useState(false);
  const [showScriptReader, setShowScriptReader] = useState(false);
  const [showStylePicker, setShowStylePicker] = useState(false);
  const [showLoraTrainer, setShowLoraTrainer] = useState(false);
  const [customStylesLoaded, setCustomStylesLoaded] = useState(false);
  // License
  const [license, setLicense] = useState<License | null>(null);
  useCredits(); // redraw when the plan or the balance changes
  const isPro = licenseService.isPro();
  const currentTier = getTier(licenseService);
  const tierAccent = TIER_COLORS[currentTier].accent;
  const [showActivateLicense, setShowActivateLicense] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  // Drawing on this computer. `modelMissing` is null until the engine was asked.
  const [modelMissing, setModelMissing] = useState<boolean | null>(null);
  const [localBarHidden, setLocalBarHidden] = useState(false);
  const setup = useLocalSetup();
  const drawing = localDrawing(setup, serviceStatus, modelMissing, isPro);
  // Pro and Studio only see it when they asked for local drawing.
  const faster = drawing.ready ? fasterDrawing(setup) : null;
  const showLocalBar = !localBarHidden && (faster ? !isPro : !drawing.ready && (isPro ? setup.download : setup.phase !== 'off' || !drawing.busy));
  const shownStatus: ServiceStatus = setup.phase === 'working'
    ? { ollama: serviceStatus.ollama === 'connected' ? 'connected' : 'checking', comfyui: serviceStatus.comfyui === 'connected' ? 'connected' : 'checking' }
    : serviceStatus;
  // Pro model upgrade banner
  const [proModelInstalled, setProModelInstalled] = useState(false);
  const [proModelDownloading, setProModelDownloading] = useState(false);
  const [proModelPct, setProModelPct] = useState(0);
  const [proBannerHidden, setProBannerHidden] = useState(() => !!localStorage.getItem('proModelBannerHidden'));
  // Phase 13 — Shared Studio
  const [isSharedSession, setIsSharedSession] = useState(false);
  const [sessionUsers, setSessionUsers] = useState<Array<{ userId: string; userName: string }>>([]);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showSharedStudioOnboarding, setShowSharedStudioOnboarding] = useState(false);
  const [collaboratorCursors, setCollaboratorCursors] = useState<Map<string, { userId: string; userName: string; panelId: string | null; x: number; y: number }>>(new Map());
  const [invite, setInvite] = useState<{ projectId: string; supabaseUrl?: string; needsKey: boolean; hasWork: boolean } | null>(null);
  const justLoaded = useRef(false);
  const [sharedStudioConnectionStatus, setSharedStudioConnectionStatus] = useState<SharedStudioConnectionStatus>('disconnected');
  const cursorBroadcastThrottle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressRef = useRef(progress);
  useEffect(() => { progressRef.current = progress; }, [progress]);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleProgressClear = () => {
    if (progressTimerRef.current) clearTimeout(progressTimerRef.current);
    progressTimerRef.current = setTimeout(() => {
      setProgress(null);
      progressTimerRef.current = null;
    }, 2000);
  };

  const cancelProgressClear = () => {
    if (progressTimerRef.current) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  };

  // projectRef — always holds the latest project so callbacks registered once (deep-link
  // join, SharedStudio request_state responder) never read a stale closure value.
  const projectRef = useRef(project);
  useEffect(() => { projectRef.current = project; }, [project]);
  const [estimatedGenerationSeconds, setEstimatedGenerationSeconds] = useState<number | null>(null);
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedPath = useRef<string | null>(null);

  // ── Telemetry init ───────────────────────────────────────────────────────────
  useEffect(() => {
    telemetryService.init();
  }, []);

  // ── Tier accent CSS variables ─────────────────────────────────────────────────
  useEffect(() => {
    document.documentElement.style.setProperty('--tier-accent', tierAccent);
    document.documentElement.style.setProperty('--tier-accent-20', `${tierAccent}20`);
    document.documentElement.style.setProperty('--tier-accent-40', `${tierAccent}40`);
  }, [tierAccent]);

  // ── Settings + License load ───────────────────────────────────────────────────
  useEffect(() => {
    settingsService.load();
    licenseService.load().then(() => setLicense(licenseService.getLicense()));
    customStyleService.load().then(() => {
      setCustomStylesLoaded(true);
      // Resume polling for any training jobs that were in-progress when the app closed
      const inProgress = customStyleService.getCustomStyles()
        .filter(s => s.trainingStatus === 'training' && s.trainingJobId);
      inProgress.forEach(followTraining);
    });
  }, []);

  /** Waits for a style training in the background and tells the user how it ended. */
  function followTraining(style: StyleProfile) {
    customStyleService.watchTraining(style)
      .then(() => showToast(`✦ "${style.name}" brand style is ready!`))
      .catch((err) => showToast(`Training "${style.name}" failed: ${err instanceof Error ? err.message : 'unknown error'}`))
      .finally(() => setCustomStylesLoaded((prev) => !prev));
  }

  function showToast(text: string, ms = 5000) {
    setCloudToast(text);
    setTimeout(() => setCloudToast((current) => (current === text ? null : current)), ms);
  }

  /** Shows why a job failed. A job the user stopped themself just clears the progress. */
  /** Goes up with every Cancel. A job that sees a new number stops and keeps quiet about it. */
  const stops = useRef(0);

  function showFailure(panelId: string, message: string, err: unknown) {
    if (isCanceled(err)) { setProgress(null); return; }
    setProgress({ panelId, status: 'error', progress: 0, message, error: err instanceof Error ? err.message : 'Unknown error' });
    if (outOfCredits(err instanceof Error ? err.message : null)) void licenseService.refreshCredits();
  }

  // ── Hardware speed estimate (for slow-machine hint in ShotInput) ──────────────
  useEffect(() => {
    window.electronAPI?.getSystemMemory?.().then((info) => {
      if (info.speedCategory === 'slow') {
        const estimate = info.isAppleSilicon
          ? info.totalGB >= 8 ? 180 : 300
          : 240;
        setEstimatedGenerationSeconds(estimate);
      }
    }).catch(() => {});
  }, []);

  // ── Service status polling ───────────────────────────────────────────────────
  const checkServicesRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    async function checkServices() {
      const [ollamaOk, comfyStatus] = await Promise.all([
        ollamaService.checkConnection(),
        comfyUIService.checkConnection(),
      ]);
      setServiceStatus({
        ollama: ollamaOk ? 'connected' : 'disconnected',
        comfyui: comfyStatus.connected ? 'connected' : 'disconnected',
      });
      if (comfyStatus.connected) {
        comfyUIService.checkWanModelAvailability().then((r) => {
          setWanModelAvailable(r.available);
          setWanModelWarning(r.warning);
        });
      } else {
        setWanModelAvailable(null);
        setWanModelWarning(undefined);
      }
    }
    checkServicesRef.current = checkServices;
    checkServices();
    const interval = setInterval(checkServices, 15000);
    return () => clearInterval(interval);
  }, []);

  // Every finished part of the setup is used at once, not at the next poll.
  useLayoutEffect(() => {
    setServiceStatus((s) => ({ ollama: s.ollama === 'connected' ? s.ollama : 'checking', comfyui: s.comfyui === 'connected' ? s.comfyui : 'checking' }));
    checkServicesRef.current?.();
  }, [setup.phase, setup.step]);

  // ── Has the drawing engine a model? ───────────────────────────────────────────
  useEffect(() => {
    if (serviceStatus.comfyui !== 'connected') { setModelMissing(null); return; }
    comfyUIService.getAvailableCheckpoints().then((checkpoints) => {
      setModelMissing(checkpoints.length === 0);
      setProModelInstalled(checkpoints.some((c) => /realvisxl/i.test(c)));
    }).catch(() => setModelMissing(false)); // cannot tell: do not stand in the way
  }, [serviceStatus.comfyui, setup.phase]);

  // ── Drawing on this computer ──────────────────────────────────────────────────
  /** The panel that waits for the setup, so its message goes away when drawing works. */
  const blocked = useRef(false);
  const wasBusy = useRef(false);
  useEffect(() => { setLocalBarHidden(false); }, [setup.phase, setup.faster]);
  useEffect(() => {
    if (setup.phase === 'working' && setup.download) wasBusy.current = true;
    if (!drawing.ready) return;
    if (blocked.current) { blocked.current = false; setProgress((p) => (p?.waiting ? null : p)); }
    if (wasBusy.current && setup.phase === 'ready') { wasBusy.current = false; showToast('Drawing on this computer is ready.'); }
  }, [drawing.ready, setup.phase, setup.download]);

  // ── Work without a file ─────────────────────────────────────────────────────
  const [askUnsaved, setAskUnsaved] = useState<((answer: 'save' | 'discard' | 'cancel') => void) | null>(null);
  const restored = useRef(false); // until then the copy of the last session must not be touched
  const hasWork = !project.panels.every(isUntouchedPanel) || project.characters.length > 0;

  /** Saves to the project's file. Without one, a copy is kept that comes back at the next start. */
  async function keepWork(): Promise<void> {
    if (lastSavedPath.current && await saveProjectToPath(lastSavedPath.current, project)) return;
    if (isSharedSession) return; // the team has it
    if (hasWork) await window.electronAPI?.keepUnsaved?.(project);
    else await window.electronAPI?.clearUnsaved?.();
  }
  const keepWorkNow = useRef(keepWork);
  keepWorkNow.current = keepWork;
  useEffect(() => window.electronAPI?.onKeepWork?.(() => keepWorkNow.current()), []);
  useEffect(() => {
    window.electronAPI?.loadUnsaved?.().then((last) => {
      if (last?.panels?.length) {
        openProject({ ...last, filePath: null });
        showToast('Your last project is back. It has no file yet, so save it when you like.', 8000);
      }
    }).catch(() => {}).finally(() => { restored.current = true; });
  }, []);

  /** Before another project takes this one's place. Returns false when it should stay. */
  async function mayLeaveProject(): Promise<boolean> {
    if (isSharedSession || !window.electronAPI) return true;
    if (lastSavedPath.current) return saveProjectToPath(lastSavedPath.current, project);
    if (!hasWork) return true;
    const answer = await new Promise<'save' | 'discard' | 'cancel'>((resolve) => setAskUnsaved(() => resolve));
    setAskUnsaved(null);
    if (answer === 'cancel' || (answer === 'save' && !await handleSave())) return false;
    await window.electronAPI.clearUnsaved?.();
    return true;
  }

  // ── Auto-save ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = setTimeout(() => {
      if (restored.current) void keepWork();
    }, lastSavedPath.current ? 30_000 : 5_000);
    return () => { if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current); };
  }, [project]);

  const activePanel = project.panels.find((p) => p.id === activePanelId) ?? null;
  const hasMotionClips = project.panels.some((p) => p.motionClipPath || p.motionClipData);
  const isPanelGenerating = (panelId: string) =>
    (progress !== null &&
      progress.panelId === panelId &&
      progress.status !== 'complete' &&
      progress.status !== 'error') ||
    voiceGeneratingPanelId === panelId;
  const effectiveAspectRatio = safeGetAspectRatio(
    activePanel?.aspectRatioId || project.aspectRatioId || DEFAULT_ASPECT_RATIO_ID,
    licenseService.isStudio()
  );

  // ── Panel operations ─────────────────────────────────────────────────────────
  function addPanel() {
    const panel = createEmptyPanel(project.panels.length);
    setProject((prev) => ({ ...prev, panels: [...prev.panels, panel], updatedAt: Date.now() }));
    setActivePanelId(panel.id);
    setShotInput('');
  }

  /** Deleting is one click on a small button, so for ten seconds it can be taken back. */
  function offerUndo(text: string, putBack: () => void) {
    const offer = { projectId: project.id, text, putBack };
    setRemoved(offer);
    setTimeout(() => setRemoved((current) => (current === offer ? null : current)), 10_000);
  }

  function deletePanel(id: string) {
    const at = project.panels.findIndex((p) => p.id === id);
    const panel = project.panels[at];
    if (panel && (panel.shotDescription || panel.generatedImageData)) {
      offerUndo(`Panel ${at + 1} was deleted.`, () => {
        setProject((prev) => {
          if (prev.panels.some((p) => p.id === id)) return prev;
          const panels = [...prev.panels];
          panels.splice(at, 0, { ...panel, updatedAt: Date.now() });
          return { ...prev, panels: panels.map((p, i) => ({ ...p, order: i })), updatedAt: Date.now() };
        });
        setActivePanelId(id);
      });
    }
    setProject((prev) => {
      const panels = prev.panels.filter((p) => p.id !== id).map((p, i) => ({ ...p, order: i }));
      return { ...prev, panels, updatedAt: Date.now() };
    });
    if (activePanelId === id) {
      const remaining = project.panels.filter((p) => p.id !== id);
      setActivePanelId(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
    }
  }

  function updatePanel(id: string, updates: Partial<Panel> | ((current: Panel) => Partial<Panel>)) {
    setProject((prev) => ({
      ...prev,
      panels: prev.panels.map((p) => p.id === id ? { ...p, ...(typeof updates === 'function' ? updates(p) : updates), updatedAt: Date.now() } : p),
      updatedAt: Date.now(),
    }));
  }

  function reorderPanels(panels: Panel[]) {
    setProject((prev) => ({ ...prev, panels, updatedAt: Date.now() }));
  }

  // ── Character operations ─────────────────────────────────────────────────────

  /** Full character creation flow: ComfyUI portrait generation */
  async function handleCreateCharacter(name: string, description: string) {
    if (serviceStatus.comfyui !== 'connected' && !isPro) {
      setCharProgress({ characterId: '', stage: 'error', message: drawing.title, error: `Characters need it for their picture. ${drawing.text}` });
      return;
    }

    // Create placeholder immediately so it shows in the list
    const character = characterLibraryService.create(name, description, project.id);

    setProject((prev) => ({
      ...prev,
      characters: [...prev.characters, character],
      updatedAt: Date.now(),
    }));

    const charId = character.id;

    // ── Stage 1: Generate reference portrait ──────────────────────────────────
    setCharProgress({ characterId: charId, stage: 'generating-reference', message: `Generating ${name} portrait…` });

    try {
      const imageData = await comfyUIService.generateCharacterReference(
        description,
        (prog, msg) => setCharProgress({ characterId: charId, stage: 'generating-reference', message: msg })
      );

      // Save image to disk
      let savedPath: string | null = null;
      if (window.electronAPI) {
        const b64 = imageData.replace(/^data:image\/[^;]+;base64,/, '');
        const result = await window.electronAPI.saveImage(b64, `char_${charId}.png`);
        if (result.success) savedPath = result.filePath ?? null;
      }

      // Update character with reference image
      const updated = characterLibraryService.update(charId, {
        referenceImagePath: savedPath,
        referenceImageData: imageData,
      });

      if (updated) {
        setProject((prev) => ({
          ...prev,
          characters: prev.characters.map((c) => c.id === charId ? updated : c),
          updatedAt: Date.now(),
        }));
      }

      setCharProgress({ characterId: charId, stage: 'complete', message: `${name} created` });
      setTimeout(() => setCharProgress(null), 3000);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      setCharProgress({ characterId: charId, stage: 'error', message: 'Character generation failed', error: msg });
    }
  }

  function deleteCharacter(id: string) {
    const character = characterLibraryService.get(id);
    const usedIn = project.panels.filter((p) => p.characters.includes(id)).map((p) => p.id);
    if (character) {
      offerUndo(`${character.name} was deleted.`, () => {
        characterLibraryService.loadFromProject([...characterLibraryService.getAll().filter((c) => c.id !== id), character]);
        setProject((prev) => ({
          ...prev,
          characters: characterLibraryService.getAll(),
          panels: prev.panels.map((p) => (usedIn.includes(p.id) ? { ...p, characters: [...new Set([...p.characters, id])] } : p)),
          updatedAt: Date.now(),
        }));
      });
    }
    characterLibraryService.delete(id);
    setProject((prev) => ({
      ...prev,
      characters: prev.characters.filter((c) => c.id !== id),
      panels: prev.panels.map((p) => ({ ...p, characters: p.characters.filter((cid) => cid !== id) })),
      updatedAt: Date.now(),
    }));
  }

  // ── Panel generation ─────────────────────────────────────────────────────────
  async function generate(
    panelId: string,
    description: string,
    overrideCharacterIds?: string[],
    overrideConstraints?: Partial<ShotConstraints>,
    panelOverride?: Panel,
    panels: Panel[] = project.panels,
    best = false,
  ): Promise<string | undefined> {
    if (!description.trim()) return;
    // Pro and Studio read and draw shots in the cloud. The free app needs both local engines.
    if (!isPro && !drawing.ready) {
      // Keep what was written. A changed description has to be read again before it is drawn.
      const panel = panelOverride ?? project.panels.find((p) => p.id === panelId);
      if (panel?.shotDescription !== description) updatePanel(panelId, { shotDescription: description, ownSettings: ownSettings(panel), structuredPrompt: null });
      blocked.current = true;
      setProgress({ panelId, status: 'error', waiting: true, progress: 0, message: drawing.title, error: `Your shot is saved. ${drawing.text}` });
      return;
    }

    const run = stops.current;
    cancelProgressClear();
    setProgress({ panelId, status: 'parsing', progress: 0, message: 'Reading the shot…' });

    try {
      // Prefer explicit panelOverride so callers that create a panel and immediately call
      // generate() don't read stale React state before setProject() has committed.
      const panel = panelOverride ?? project.panels.find((p) => p.id === panelId);
      // Re-parse only when shot description has changed or no structured prompt exists yet.
      const needsReparse = !panel?.structuredPrompt || panel.shotDescription !== description;
      // Values that the last reading filled in belong to the old description. Only the user's
      // own choices carry over to a new one.
      const previous = ownSettings(panel);
      const own: OwnSettings = { ...(needsReparse ? keptSettings(previous) : previous), ...keptSettings(overrideConstraints ?? {}) };
      const constraints = [
        own.shotType ? `Shot type: ${own.shotType}` : '',
        own.angle    ? `Camera angle: ${own.angle}` : '',
        own.mood     ? `Mood: ${own.mood}`          : '',
      ].filter(Boolean).join('. ');
      const fullDescription = constraints ? `${constraints}. ${description}` : description;

      // The user's own settings always win over the reading, also when they changed them later.
      const structuredPrompt: StructuredPrompt = {
        ...(needsReparse ? await ollamaService.parseShot(fullDescription) : panel!.structuredPrompt!),
        ...own,
      };
      if (stops.current !== run) return;

      // As it is now: a style chosen a moment ago, in the start window, is not in `project` yet.
      const { style, aspectRatioId } = projectRef.current;

      // additionalDetails carries the full raw prompt, so details are never lost even if parsing
      // is imperfect. The user's own edit of it is kept, also in projects from older versions.
      if (!own.additionalDetails && (needsReparse || panel?.ownSettings)) {
        structuredPrompt.additionalDetails = fullDescription;
      }

      // Preserve user's pre-set constraints — fall back to parsed values only if unset
      updatePanel(panelId, {
        shotDescription: description,
        structuredPrompt,
        ownSettings: own,
        shotType: structuredPrompt.shotType,
        angle:    structuredPrompt.angle,
        mood:     structuredPrompt.mood,
      });

      setProgress({ panelId, status: 'generating', progress: 15, message: 'Starting…' });

      // Pass character IDs so generateImage can resolve IP-Adapter references.
      // overrideCharacterIds is used by handleScriptGenerate to avoid stale closure issues
      // when panels are batch-created before sequential generation begins.
      const characterIds = overrideCharacterIds ?? panel?.characters ?? [];

      // Resolve effective aspect ratio: panel override → project default → global default.
      // safeGetAspectRatio enforces tier restrictions — if the stored ratio is Studio-only
      // and the current user isn't Studio (e.g. they received a shared project), it falls
      // back to the standard 16:9 ratio so the restricted resolution is never sent to ComfyUI.
      const requestedAspectRatio = getAspectRatio(
        panel?.aspectRatioId || aspectRatioId || DEFAULT_ASPECT_RATIO_ID
      );
      const effectiveAspectRatio = safeGetAspectRatio(
        panel?.aspectRatioId || aspectRatioId || DEFAULT_ASPECT_RATIO_ID,
        licenseService.isStudio()
      );
      if (effectiveAspectRatio.id !== requestedAspectRatio.id) {
        showToast(`Broadcast HD (${requestedAspectRatio.label}) is Studio-only — generating at ${effectiveAspectRatio.label} instead.`);
      }

      // Inject Director's Notes into the prompt if present
      const notesText = panel?.notes?.trim();
      const promptWithNotes: StructuredPrompt = notesText
        ? {
            ...structuredPrompt,
            additionalDetails: [structuredPrompt.additionalDetails, notesText]
              .filter(Boolean)
              .join(', '),
          }
        : structuredPrompt;

      const imageData = await comfyUIService.generateImage(
        { description, own, notes: notesText },
        promptWithNotes,
        effectiveAspectRatio,
        (prog, msg) => { if (stops.current === run) setProgress({ panelId, status: 'generating', progress: 15 + (prog * 0.85), message: msg }); },
        characterIds,
        style,
        structuredPrompt.angle,
        panel ? earlierPanels(panel, panels, style.id) : [],
        best
      );

      let savedPath: string | null = null;
      if (window.electronAPI) {
        const b64 = imageData.replace(/^data:image\/[^;]+;base64,/, '');
        const result = await window.electronAPI.saveImage(b64, `panel_${panelId}_${Date.now()}.png`);
        if (result.success) savedPath = result.filePath ?? null;
      }

      if (panel?.generatedImageData) {
        const newRevision: PanelRevision = {
          id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          imageData: panel.generatedImageData,
          prompt: panel.shotDescription,
          timestamp: Date.now(),
        };
        const currentRevisions = panel.revisions ?? [];
        updatePanel(panelId, {
          generatedImageData: imageData,
          generatedImagePath: savedPath,
          styleProfileId: style.id,
          revisions: [...currentRevisions, newRevision].slice(-20),
        });
      } else {
        updatePanel(panelId, { generatedImageData: imageData, generatedImagePath: savedPath, styleProfileId: style.id });
      }
      telemetryService.track('panel_generated', { style: style.id, hasCharacters: characterIds.length > 0 });
      setProgress({ panelId, status: 'complete', progress: 100, message: 'Complete' });
      scheduleProgressClear();
      return imageData;
    } catch (error) {
      if (stops.current !== run) return;
      // Detect model-not-found errors and surface the recovery banner
      if (
        error instanceof Error &&
        (error.message.includes('model file not found') ||
          error.message.includes('ckpt_name') ||
          error.message.includes('v1-5-pruned-emaonly'))
      ) {
        setModelMissing(true);
      }

      const isOllamaError =
        error instanceof Error &&
        (error.name === 'TimeoutError' ||
          error.message.includes('timed out') ||
          error.message.includes('Ollama'));

      if (isOllamaError && window.electronAPI?.getSystemMemory) {
        try {
          const { freeMem } = await window.electronAPI.getSystemMemory();
          const freeMB = Math.round(freeMem / (1024 * 1024));
          if (freeMem < 1.5 * 1024 * 1024 * 1024) {
            setProgress({
              panelId,
              status: 'error',
              progress: 0,
              message: 'Not enough memory to generate',
              error: `Your system only has ~${freeMB} MB free. Close Chrome or other apps and try again. Imagginary Pro runs on cloud GPUs with no RAM limits.`,
              errorLink: { label: 'Learn about Imagginary Pro →', url: 'https://imagginary.com/pro' },
            });
            return;
          }
        } catch {
          // fall through to generic error
        }
        setProgress({
          panelId,
          status: 'error',
          progress: 0,
          message: 'Generation timed out',
          error: 'Ollama took too long to respond. Try closing other apps and generating again.',
        });
      } else {
        showFailure(panelId, 'Generation failed', error);
      }
    }
  }

  async function handleWelcomeComplete({ title, style, firstShot }: WelcomeCompleteParams) {
    // Opened again with the help button, it starts a new project and leaves the open one alone.
    if ((hasWork || lastSavedPath.current) && !await handleNewProject()) return;
    // Apply project title and style from onboarding
    setProject((prev) => ({ ...prev, title, style, updatedAt: Date.now() }));
    setShotInput(firstShot);
    setShowWelcome(false);

    // Kick off first panel generation immediately. panelOverride is passed so generate()
    // doesn't need to look up the panel from React state (which may not have committed yet).
    const panel = createEmptyPanel(0);
    setProject((prev) => ({ ...prev, panels: [panel], updatedAt: Date.now() }));
    setActivePanelId(panel.id);
    generate(panel.id, firstShot, undefined, undefined, panel);
  }

  function handleGenerate() {
    const constraints = shotConstraints.shotType || shotConstraints.angle || shotConstraints.mood
      ? shotConstraints
      : undefined;
    if (!activePanelId) {
      const panel = createEmptyPanel(project.panels.length);
      setProject((prev) => ({ ...prev, panels: [...prev.panels, panel], updatedAt: Date.now() }));
      setActivePanelId(panel.id);
      setTimeout(() => generate(panel.id, shotInput, undefined, constraints), 50);
      return;
    }
    generate(activePanelId, shotInput, undefined, constraints);
  }

  function handleRegenerate() {
    if (!activePanelId || !activePanel) return;
    generate(activePanelId, shotInput || activePanel.shotDescription);
  }

  function handleBestQuality() {
    if (!activePanelId || !activePanel) return;
    generate(activePanelId, shotInput || activePanel.shotDescription, undefined, undefined, undefined, undefined, true);
  }

  function handleUpdateStructuredPrompt(panelId: string, updates: Partial<StructuredPrompt>) {
    const panel = project.panels.find((p) => p.id === panelId);
    if (!panel?.structuredPrompt) return;
    updatePanel(panelId, {
      structuredPrompt: { ...panel.structuredPrompt, ...updates },
      ownSettings: { ...ownSettings(panel), ...updates },
    });
  }

  /** Changes from the sidebar. A shot setting is also recorded as the user's own choice. */
  function handleUpdatePanel(updates: Partial<Panel>) {
    if (!activePanelId) return;
    const settings = keptSettings(updates as OwnSettings);
    updatePanel(activePanelId, Object.keys(settings).length ? { ...updates, ownSettings: { ...ownSettings(activePanel), ...settings } } : updates);
  }

  // ── Project persistence ──────────────────────────────────────────────────────
  async function saveProjectToPath(filePath: string, proj: Project): Promise<boolean> {
    if (!window.electronAPI) return false;
    const result = await window.electronAPI.saveProject(proj, filePath);
    if (!result.success) {
      setLoadError(`Your project was not saved: ${result.error ?? 'unknown error'}`);
      return false;
    }
    lastSavedPath.current = filePath;
    void window.electronAPI.clearUnsaved?.();
    return true;
  }

  /** Returns false when nothing was saved. */
  async function handleSave(): Promise<boolean> {
    if (!window.electronAPI) return false;
    setIsSaving(true);
    try {
      let filePath = lastSavedPath.current ?? project.filePath;
      if (!filePath) {
        const result = await window.electronAPI.showSaveDialog({
          title: 'Save Project',
          defaultPath: `${project.title}.imagginary`,
          filters: [{ name: 'Imagginary', extensions: ['imagginary'] }],
        });
        if (result.canceled || !result.filePath) return false;
        filePath = result.filePath;
      }
      const updated = { ...project, filePath, updatedAt: Date.now() };
      setProject(updated);
      const saved = await saveProjectToPath(filePath, updated);
      if (saved) showToast('Saved.', 2000);
      return saved;
    } finally {
      setIsSaving(false);
    }
  }

  /** Nothing may be lost when the app restarts for an update. */
  async function saveForRestart(): Promise<boolean> {
    if (lastSavedPath.current) return saveProjectToPath(lastSavedPath.current, project);
    if (!hasWork || isSharedSession) return true;
    return !!(await window.electronAPI?.keepUnsaved?.(project))?.success || handleSave();
  }

  async function handleLoad() {
    if (!window.electronAPI) return;
    const result = await window.electronAPI.showOpenDialog({
      title: 'Open Project',
      filters: [{ name: 'Imagginary', extensions: ['imagginary'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths?.[0]) return;
    if (!await mayLeaveProject()) return;
    if (isSharedSession) await handleLeaveSharedSession(); // the team keeps its project

    const loadResult = await window.electronAPI.loadProject(result.filePaths[0]);
    if (!loadResult.success || !loadResult.data) {
      setLoadError(`Could not open project: ${loadResult.error ?? 'File may be corrupted or from an older version.'}`);
      return;
    }

    // The file may have been moved or copied since it was saved: keep using the one just opened.
    openProject({ ...loadResult.data, filePath: result.filePaths[0] });
  }

  /** Shows a project, brought up to date if it comes from an older version. */
  function openProject(loaded: Project) {
    setLoadError(null);
    // Migrate pre-Phase-8 StyleProfile (missing id/negativePrompt/tier)
    const migratedStyle = migrateStyleProfile(loaded.style);
    let migratedProject = migratedStyle !== loaded.style ? { ...loaded, style: migratedStyle } : loaded;
    // Migrate projects that predate aspect ratio support
    if (!migratedProject.aspectRatioId) {
      migratedProject = { ...migratedProject, aspectRatioId: DEFAULT_ASPECT_RATIO_ID };
    }
    // Migrate panels that predate Phase 6B (add poseClipPath / poseClipData defaults)
    const panelsNeedMigration = migratedProject.panels.some(
      (p) => p.poseClipPath === undefined || p.poseClipData === undefined
    );
    if (panelsNeedMigration) {
      migratedProject = {
        ...migratedProject,
        panels: migratedProject.panels.map((p) => ({
          ...p,
          poseClipPath: p.poseClipPath ?? null,
          poseClipData: p.poseClipData ?? null,
        })),
      };
    }
    setProject(migratedProject);
    lastSavedPath.current = migratedProject.filePath;
    characterLibraryService.loadFromProject(migratedProject.characters);
    setActivePanelId(migratedProject.panels.length > 0 ? migratedProject.panels[0].id : null);
    // Auto-save after migration so the file is updated on disk
    if (migratedStyle !== loaded.style && migratedProject.filePath) {
      saveProjectToPath(migratedProject.filePath, migratedProject);
    }
  }

  async function handleNewProject(): Promise<boolean> {
    if (!await mayLeaveProject()) return false;
    if (isSharedSession) void handleLeaveSharedSession(); // the team keeps its project
    const proj = createEmptyProject('Untitled Project');
    const firstPanel = createEmptyPanel(0);
    setProject({ ...proj, panels: [firstPanel] });
    setActivePanelId(firstPanel.id);
    setShotInput('');
    setProgress(null);
    setCharProgress(null);
    lastSavedPath.current = null;
    characterLibraryService.loadFromProject([]);
    return true;
  }

  // ── Phase 13 — Shared Studio ──────────────────────────────────────────────────
  function handleSharedStudioEvent(event: SharedStudioEvent) {
    switch (event.type) {
      case 'loaded': // the team's project is here
        lastSavedPath.current = null;
        justLoaded.current = true;
        break;
      case 'cursor':
        setCollaboratorCursors(prev => {
          const next = new Map(prev);
          if (event.x === -1 && event.y === -1) {
            next.delete(event.userId);
          } else {
            next.set(event.userId, { userId: event.userId, userName: event.userName, panelId: event.panelId, x: event.x, y: event.y });
          }
          return next;
        });
        break;
      case 'user_joined':
        setSessionUsers((prev) => [
          ...prev.filter((u) => u.userId !== event.userId),
          { userId: event.userId, userName: event.userName },
        ]);
        break;
      case 'user_left':
        setSessionUsers((prev) => prev.filter((u) => u.userId !== event.userId));
        setCollaboratorCursors(prev => { const next = new Map(prev); next.delete(event.userId); return next; });
        break;
    }
  }

  // Keep a stable ref to handleSharedStudioEvent so useEffect callbacks registered
  // with an empty dep array (mount-only) always call the latest version of the handler,
  // not the stale closure captured at mount time.
  const handleSharedStudioEventRef = useRef(handleSharedStudioEvent);
  useEffect(() => { handleSharedStudioEventRef.current = handleSharedStudioEvent; });

  /** Shares the open project, or opens a teammate's project instead of it. */
  async function joinShared(projectId: string) {
    setInvite(null);
    setSessionUsers([]);
    const load = projectId !== projectRef.current.id;
    const joined = await sharedStudioService.joinProject(projectId, {
      onEvent: (event) => handleSharedStudioEventRef.current(event),
      getProject: () => projectRef.current,
      setProject,
    }, { load });
    if (joined) { setIsSharedSession(true); return; }
    await handleLeaveSharedSession();
    showToast('Could not connect. Check the Supabase address and key in Settings → Shared Studio.');
  }

  function startSharedSession() {
    if (!licenseService.isStudio()) return;
    if (isSharedSession) { void handleLeaveSharedSession(); return; }
    if (!sharedStudioService.isConfigured()) {
      setShowSharedStudioOnboarding(true);
      return;
    }
    void joinShared(project.id);
  }

  /** An invite link was opened. The key of the team's Supabase is needed once, and open work must not get lost. */
  function openInvite(projectId: string, supabaseUrl: string | undefined) {
    if (!licenseService.isStudio()) { showToast('This invite requires a Studio subscription to join'); return; }
    if (sharedStudioService.isInSession() && sharedStudioService.getProjectId() === projectId) return;
    const needsKey = !sharedStudioService.isConfigured() || (!!supabaseUrl && supabaseUrl !== settingsService.getKey('supabaseUrl'));
    const open = projectRef.current;
    const hasWork = open.id !== projectId && (open.characters.length > 0 || open.panels.some((p) => p.shotDescription || p.generatedImageData));
    if (needsKey || hasWork) setInvite({ projectId, supabaseUrl, needsKey, hasWork });
    else void joinShared(projectId);
  }
  const openInviteRef = useRef(openInvite);
  useEffect(() => { openInviteRef.current = openInvite; });

  function handleCopyInviteLink() {
    const supabaseUrl = settingsService.getKey('supabaseUrl') || '';
    if (!project.id || !supabaseUrl) return;
    const link = `imagginary://join?project=${encodeURIComponent(project.id)}&supabase=${encodeURIComponent(supabaseUrl)}`;
    navigator.clipboard.writeText(link);
  }

  async function handleLeaveSharedSession() {
    await sharedStudioService.leaveProject();
    setIsSharedSession(false);
    setSessionUsers([]);
    setCollaboratorCursors(new Map());
  }

  function handleCursorMove(panelId: string, x: number, y: number) {
    if (!isSharedSession) return;
    if (cursorBroadcastThrottle.current) return;
    cursorBroadcastThrottle.current = setTimeout(() => {
      cursorBroadcastThrottle.current = null;
    }, 150);
    sharedStudioService.broadcastCursor(panelId, x, y);
  }

  // Register connection-status listener whenever a shared session is active
  useEffect(() => {
    if (!isSharedSession) return;
    setSharedStudioConnectionStatus(sharedStudioService.getConnectionStatus());
    sharedStudioService.setConnectionStatusListener(setSharedStudioConnectionStatus);
    return () => sharedStudioService.setConnectionStatusListener(() => {});
  }, [isSharedSession]);

  // Tell teammates what changed, half a second after the last change
  useEffect(() => {
    if (!isSharedSession) return;
    characterLibraryService.loadFromProject(project.characters);
    const timer = setTimeout(() => sharedStudioService.projectChanged(), 500);
    return () => clearTimeout(timer);
  }, [project, isSharedSession]);

  // A teammate may have removed the panel that is open here, or changed its text
  const sharedText = isSharedSession ? project.panels.find((p) => p.id === activePanelId)?.shotDescription : undefined;
  const lastSharedText = useRef<{ id: string | null; text?: string }>({ id: null });
  useEffect(() => {
    if (!isSharedSession) return;
    const loaded = justLoaded.current;
    justLoaded.current = false;
    if ((activePanelId || loaded) && !project.panels.some((p) => p.id === activePanelId)) {
      if (!loaded) showToast('A teammate removed the panel you were viewing');
      setActivePanelId(project.panels[0]?.id ?? null);
      return;
    }
    const last = lastSharedText.current;
    // Only when nothing else was typed here in the meantime
    if (last.id === activePanelId && last.text !== sharedText) setShotInput((typed) => (typed === (last.text ?? '') ? sharedText ?? '' : typed));
    lastSharedText.current = { id: activePanelId, text: sharedText };
  }, [isSharedSession, project.panels, activePanelId, sharedText]);

  // Listen for deep-link join events from electron main process
  useEffect(() => window.electronAPI?.onSharedStudioJoin?.(
    ({ projectId, supabaseUrl }: { projectId: string; supabaseUrl?: string }) => openInviteRef.current(projectId, supabaseUrl),
  ), []);

  async function handleGenerateAnimatic() {
    setIsExporting(true);
    setExportProgress(0);
    try {
      const result = await animaticExporter.export(project.panels, (percent) => setExportProgress(percent));
      if (result.success) telemetryService.track('animatic_exported', { panelCount: project.panels.length });
      if (!result.success) {
        setExportError(result.error ?? 'Export failed. Please try again.');
        setTimeout(() => setExportError(null), 5000);
      }
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  }

  async function handleExportMotionComic() {
    setIsExportingMotionComic(true);
    setMotionComicProgress(0);
    try {
      const result = await motionComicExporter.export(project.panels, setMotionComicProgress);
      if (!result.success) {
        setExportError(result.error ?? 'Export failed. Please try again.');
        setTimeout(() => setExportError(null), 5000);
      }
    } finally {
      setIsExportingMotionComic(false);
      setMotionComicProgress(0);
    }
  }

  // ── Phase 7 — Script Reader ───────────────────────────────────────────────────
  /**
   * Sequential panel generation from a parsed screenplay.
   * Generates one panel at a time — architectural constraint of local ComfyUI processing.
   * A future cloud/parallel implementation can replace this loop without changing callers.
   */
  async function handleScriptGenerate(
    shots: ScriptShot[],
    onProgress: (current: number, total: number) => void
  ): Promise<void> {
    if (shots.length === 0) return;

    // A new project starts with one blank panel. The first shot takes its place.
    const blankId = project.panels.length === 1 && isUntouchedPanel(project.panels[0]) ? project.panels[0].id : null;

    // Create all panels upfront with character IDs pre-assigned
    const baseOrder = blankId ? 0 : project.panels.length;
    const script = `script_${Date.now()}`;
    const newPanels: Panel[] = shots.map((shot, i) => ({
      ...createEmptyPanel(baseOrder + i),
      shotDescription: shot.shotDescription,
      // The script reading already has everything about this shot, so it is not read a second time.
      structuredPrompt: shot.edited ? null : {
        subject: shot.subject, background: shot.background, mood: shot.mood, lighting: shot.lighting, angle: shot.angle,
        shotType: shot.shotType, timeOfDay: shot.timeOfDay, additionalDetails: shot.shotDescription,
      },
      characters: shot.assignedCharacterIds,
      scene: { script, place: shot.place, people: shot.characterNames },
    }));

    const firstNewPanelId = newPanels[0].id;

    // Add all panels in one state update, then select the first one
    setProject((prev) => ({
      ...prev,
      panels: [...prev.panels.filter((p) => p.id !== blankId), ...newPanels],
      updatedAt: Date.now(),
    }));
    setActivePanelId(firstNewPanelId);

    if (!isPro && !drawing.ready) { // one message, not one for every shot
      await generate(firstNewPanelId, newPanels[0].shotDescription, undefined, undefined, newPanels[0]);
      return;
    }

    // Generate sequentially — one at a time because ComfyUI processes one job at a time
    const run = stops.current;
    const drawn = [...newPanels]; // with their pictures: every next panel has to match the ones before
    for (let i = 0; i < newPanels.length; i++) {
      if (stops.current !== run) break; // Cancel stops the whole script, not only this panel
      onProgress(i + 1, newPanels.length);
      try {
        // Pass the panel object directly so generate() never reads stale React state.
        // overrideCharacterIds is also passed for clarity, though panelOverride.characters has the same value.
        const image = await generate(newPanels[i].id, shots[i].shotDescription, shots[i].assignedCharacterIds, undefined, newPanels[i], drawn);
        if (image) drawn[i] = { ...newPanels[i], generatedImageData: image, styleProfileId: project.style.id };
      } catch (err) {
        // Log and continue — don't abort the sequence on a single panel failure
        console.error(`Script generation: panel ${i + 1} of ${newPanels.length} failed:`, err);
      }
    }

    onProgress(newPanels.length, newPanels.length);
  }

  async function handleInpaintEdit(panelId: string, maskData: string, editDescription: string) {
    const run = stops.current;
    const panel = project.panels.find((p) => p.id === panelId);
    if (!panel?.generatedImageData) return;

    cancelProgressClear();
    setProgress({ panelId, status: 'generating', progress: 0, message: 'Preparing inpaint…' });

    try {
      const imageData = await comfyUIService.inpaintPanel(
        panel.generatedImageData,
        maskData,
        editDescription,
        (prog, msg) => setProgress({ panelId, status: 'generating', progress: prog, message: msg }),
        panel.characters,
        project.style
      );

      let savedPath: string | null = null;
      if (window.electronAPI) {
        const b64 = imageData.replace(/^data:image\/[^;]+;base64,/, '');
        const result = await window.electronAPI.saveImage(b64, `panel_${panelId}_${Date.now()}.png`);
        if (result.success) savedPath = result.filePath ?? null;
      }

      // Push current image into editHistory (session undo, max 10)
      const currentHistory = panel.editHistory ?? [];
      const newHistory = [...currentHistory, panel.generatedImageData].slice(-10);

      // Push current image into persistent revision history (max 20)
      const inpaintRevision: PanelRevision = {
        id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        imageData: panel.generatedImageData,
        prompt: editDescription,
        timestamp: Date.now(),
        label: `Edit: ${editDescription}`,
      };
      const currentRevisions = panel.revisions ?? [];
      const newRevisions = [...currentRevisions, inpaintRevision].slice(-20);

      updatePanel(panelId, {
        generatedImageData: imageData,
        generatedImagePath: savedPath ?? panel.generatedImagePath,
        editHistory: newHistory,
        revisions: newRevisions,
      });

      setProgress({ panelId, status: 'complete', progress: 100, message: 'Edit applied' });
      scheduleProgressClear();
    } catch (error) {
      if (stops.current === run) showFailure(panelId, 'Edit failed', error);
    }
  }

  async function handleAnimatePanel(panelId: string, motionDescription: string, motionEngine: MotionEngine = 'standard') {
    const panel = project.panels.find((p) => p.id === panelId);
    if (!panel?.generatedImageData) return;

    const run = stops.current;
    updatePanel(panelId, { motionDescription });
    cancelProgressClear();
    setProgress({ panelId, status: 'animating', progress: 0, message: 'Preparing…' });

    try {
      const onProg = (prog: number, msg: string) => setProgress({ panelId, status: 'animating', progress: prog, message: msg });
      const base64Video = isPro
        ? await comfyUIService.animatePanelCloud(panel.generatedImageData, motionDescription, motionEngine, onProg)
        : await comfyUIService.animatePanel(panel.generatedImageData, motionDescription, onProg);

      await setPanelClip(panelId, `clip_${panelId}`, base64Video);
      telemetryService.track('motion_generated');
      setProgress({ panelId, status: 'complete', progress: 100, message: 'Motion clip ready' });
      scheduleProgressClear();
    } catch (error) {
      if (stops.current !== run) return;
      const msg = error instanceof Error ? error.message : '';
      if (!isPro && (msg === 'WAN_MODEL_UNAVAILABLE' || msg.includes('Wan 2.2'))) {
        setProgress({
          panelId,
          status: 'error',
          progress: 0,
          message: 'Local motion is not set up',
          error: 'Motion on your own computer needs the Wan 2.2 nodes and model in ComfyUI and a GPU with 24 GB or more. Pro makes motion clips in the cloud.',
          errorLink: { label: 'Upgrade to Pro →', url: 'https://imagginary.com/pro' },
        });
        return;
      }
      showFailure(panelId, isPro ? 'Cloud animation failed' : 'Motion generation failed', error);
    }
  }

  /** Stops the running job, wherever it runs. The server returns the credits if it was in time. */
  function stopJobs() {
    stops.current++;
    window.electronAPI?.cancelCloud();
    window.electronAPI?.interruptComfyUI();
    setProgress(null);
  }

  function handleClearMotion(panelId: string) {
    updatePanel(panelId, { motionClipData: null, motionClipPath: null, motionDescription: '' });
  }

  async function handleRemoveVoice(panelId: string) {
    const panel = project.panels.find((p) => p.id === panelId);
    if (panel?.voicePath) {
      await window.electronAPI?.deleteFile?.(panel.voicePath).catch(() => {});
    }
    updatePanel(panelId, { voicePath: null, voiceCharacterId: null });
  }

  async function handleGeneratePoseAnimation(params: {
    poseTemplateIds: string[];
    description: string;
    swapped?: boolean;
  }) {
    if (!activePanelId) return;
    const panel = project.panels.find((p) => p.id === activePanelId);
    if (!panel?.generatedImageData) return;

    cancelProgressClear();
    setIsPoseGenerating(true);
    setShowPoseEditor(false);
    setProgress({
      panelId: activePanelId,
      status: 'animating',
      progress: 0,
      message: 'Drawing the pose…',
    });

    try {
      const result = await poseEngineService.generatePoseAnimation({
        imageData: panel.generatedImageData,
        description: params.description,
        poseTemplateIds: params.poseTemplateIds,
        swapped: params.swapped,
        cast: panel.characters
          .map((id) => project.characters.find((c) => c.id === id))
          .flatMap((c) => (c ? [`${c.name}: ${c.description}`] : []))
          .join('; '),
        scene: panel.structuredPrompt
          ? comfyUIService.buildPositivePrompt(
              panel.structuredPrompt,
              panel.characters.map((id) => project.characters.find((c) => c.id === id)?.description).filter(Boolean).join(', ') || null,
              project.style?.promptSuffix)
          : panel.shotDescription,
        onProgress: (pct, msg) =>
          setProgress({ panelId: activePanelId, status: 'animating', progress: pct, message: msg }),
      });

      // Save posed image to disk
      let savedPath: string | null = null;
      if (window.electronAPI?.saveImage) {
        const b64 = result.imageData.replace(/^data:[^;]+;base64,/, '');
        const saved = await window.electronAPI.saveImage(b64, `pose_${activePanelId}_${Date.now()}.png`);
        if (saved.success) savedPath = saved.filePath ?? null;
      }

      // Push current image into history for undo
      const currentHistory = panel.editHistory ?? [];
      const newHistory = [...currentHistory, panel.generatedImageData].slice(-10);
      const newRevision = {
        id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        imageData: panel.generatedImageData,
        prompt: panel.shotDescription,
        timestamp: Date.now(),
        label: 'Before pose',
      };
      const newRevisions = [...(panel.revisions ?? []), newRevision].slice(-20);

      updatePanel(activePanelId, {
        generatedImageData: result.imageData,
        generatedImagePath: savedPath ?? panel.generatedImagePath,
        editHistory: newHistory,
        revisions: newRevisions,
      });

      setProgress({
        panelId: activePanelId,
        status: 'complete',
        progress: 100,
        message: 'Pose applied',
      });
      scheduleProgressClear();
    } catch (error) {
      if (error instanceof Error && error.message === 'CONTROLNET_NOT_INSTALLED') {
        // Open the editor again: it offers the download when it receives this error
        setProgress(null);
        setPoseNeedsModel(true);
        setShowPoseEditor(true);
        return;
      }
      showFailure(activePanelId, 'Pose generation failed', error);
    } finally {
      setIsPoseGenerating(false);
    }
  }

  function handleCancelPose() {
    poseEngineService.cancel();
    setIsPoseGenerating(false);
    setProgress(null);
  }

  /** Writes a clip to disk and returns its path. Local clips are WebP, cloud clips MP4. */
  async function saveClip(name: string, data: string): Promise<string | null> {
    const ext = data.startsWith('data:image/webp') ? 'webp' : 'mp4';
    const saved = await window.electronAPI?.saveVideo(data.replace(/^data:[^;]+;base64,/, ''), `${name}_${Date.now()}.${ext}`);
    return saved?.success ? saved.filePath ?? null : null;
  }

  async function setPanelClip(panelId: string, name: string, data: string) {
    const path = await saveClip(name, data);
    const seconds = await clipSeconds(data);
    // As with a voice line: a panel lasts at least as long as its clip, or the Motion Comic cuts the clip off.
    updatePanel(panelId, (panel) => ({
      motionClipData: data, motionClipPath: path,
      duration: Math.max(panel.duration, seconds ? Math.min(10, Math.floor(seconds * 2) / 2) : 0),
    }));
  }

  async function handleApplyMotionClip({ clipId, videoData }: { clipId: string; videoData: string }) {
    setShowMotionLibrary(false);
    if (activePanelId) await setPanelClip(activePanelId, `motion_${clipId}`, videoData);
  }

  async function handleVideoTransferComplete(videoData: string) {
    setShowVideoTransfer(false);
    if (activePanelId) await setPanelClip(activePanelId, `transfer_${activePanelId}`, videoData);
  }

  async function handleVoiceComplete(wavPath: string, characterId: string | null) {
    if (!activePanelId) return;
    const panel = project.panels.find((p) => p.id === activePanelId);
    if (panel?.voicePath && panel.voicePath !== wavPath) {
      await window.electronAPI?.deleteFile?.(panel.voicePath).catch(() => {});
    }
    // A panel must last at least as long as its line, or the next panel's voice talks over it.
    const seconds = await audioSeconds(wavPath);
    const duration = Math.max(panel?.duration ?? 3, seconds ? Math.ceil(seconds * 2) / 2 : 0);
    // A new line no longer matches an older lip sync clip.
    updatePanel(activePanelId, {
      voicePath: wavPath,
      voiceCharacterId: characterId,
      duration,
      ...(panel?.voicePath !== wavPath ? { lipSyncPath: null, lipSyncData: null } : {}),
    });
    telemetryService.track('voice_generated');
  }

  async function handleLipSyncComplete(videoData: string) {
    if (!activePanelId) return;
    updatePanel(activePanelId, { lipSyncData: videoData, lipSyncPath: await saveClip(`lipsync_${activePanelId}`, videoData) });
    telemetryService.track('lipsync_generated');
  }

  /** Shows an older image and saves it as the panel's file, so exports use it too. */
  async function showImage(panelId: string, imageData: string, updates: Partial<Panel>) {
    updatePanel(panelId, { generatedImageData: imageData, ...updates });
    const saved = await window.electronAPI?.saveImage(imageData.replace(/^data:image\/[^;]+;base64,/, ''), `panel_${panelId}_${Date.now()}.png`);
    updatePanel(panelId, { generatedImagePath: saved?.success ? saved.filePath ?? null : null });
  }

  function handleUndoEdit(panelId: string) {
    const panel = project.panels.find((p) => p.id === panelId);
    if (!panel?.editHistory?.length) return;
    const history = [...panel.editHistory];
    const previous = history.pop()!;
    showImage(panelId, previous, { editHistory: history });
  }

  function handleRestoreRevision(panelId: string, revision: PanelRevision) {
    const panel = project.panels.find((p) => p.id === panelId);
    if (!panel) return;
    const currentRevisions = panel.revisions ?? [];
    // Save current image as a revision before restoring, so the restore is reversible
    const beforeRestoreRevision: PanelRevision | undefined = panel.generatedImageData
      ? {
          id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          imageData: panel.generatedImageData,
          prompt: panel.shotDescription,
          timestamp: Date.now(),
          label: 'Before restore',
        }
      : undefined;
    const remaining = currentRevisions.filter((r) => r.id !== revision.id);
    const newRevisions = beforeRestoreRevision
      ? [...remaining, beforeRestoreRevision].slice(-20)
      : remaining;
    showImage(panelId, revision.imageData, { revisions: newRevisions });
  }

  async function handleExportPanel() {
    if (!activePanel?.generatedImageData || !window.electronAPI) return;
    const result = await window.electronAPI.showSaveDialog({
      title: 'Export Panel',
      defaultPath: `panel_${(activePanel.order + 1).toString().padStart(2, '0')}.png`,
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return;
    const b64 = activePanel.generatedImageData.replace(/^data:image\/[^;]+;base64,/, '');
    const saved = await window.electronAPI.exportImage(b64, result.filePath);
    if (!saved.success) {
      setExportError(saved.error ?? 'The panel could not be exported');
      setTimeout(() => setExportError(null), 5000);
    }
  }

  async function handleExportPanelWithVoice() {
    if (!activePanel?.generatedImagePath || !activePanel?.voicePath || !window.electronAPI) return;
    const padded = (activePanel.order + 1).toString().padStart(2, '0');
    const result = await window.electronAPI.showSaveDialog({
      title: 'Export Panel with Voice',
      defaultPath: `panel_${padded}_with_voice.mp4`,
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
    });
    if (result.canceled || !result.filePath) return;
    const exportResult = await window.electronAPI.exportPanelWithVoice({
      imagePath: activePanel.generatedImagePath,
      voicePath: activePanel.voicePath,
      outputPath: result.filePath,
    });
    if (!exportResult?.success) {
      setExportError(exportResult?.error ?? 'Export with voice failed');
      setTimeout(() => setExportError(null), 5000);
    }
  }

  async function handleExportPDF() {
    const result = await productionExporter.exportPDF(project.panels, project.title);
    telemetryService.track('pdf_exported');
    if (result.success && result.droppedCount && result.droppedCount > 0) {
      const n = result.droppedCount;
      setExportError(`Note: ${n} panel${n > 1 ? 's were' : ' was'} excluded from the PDF — generate images for all panels first.`);
      setTimeout(() => setExportError(null), 6000);
    }
  }

  async function handleExportXML() {
    const result = await productionExporter.exportFCPXML(project.panels, project.title);
    telemetryService.track('fcpxml_exported');
    if (result.success && result.droppedCount && result.droppedCount > 0) {
      const n = result.droppedCount;
      setExportError(`Note: ${n} panel${n > 1 ? 's were' : ' was'} excluded from the XML — save your project first to include all panels.`);
      setTimeout(() => setExportError(null), 6000);
    }
  }

  useEffect(() => {
    if (activePanel) setShotInput(activePanel.shotDescription ?? '');
    else setShotInput('');
  }, [activePanelId]);

  return (
    <div className="flex flex-col h-screen bg-gray-950 text-gray-100 overflow-hidden">
      {showWelcome && (
        <WelcomeFlow
          drawing={drawing}
          setup={setup}
          onRefreshServices={() => {
            setServiceStatus({ comfyui: 'checking', ollama: 'checking' });
            checkServicesRef.current?.();
          }}
          onComplete={(params) => { void handleWelcomeComplete(params); }}
          isPro={isPro}
          onActivateLicense={() => setShowActivateLicense(true)}
          isDismissible={welcomeDismissible}
          onDismiss={() => { localStorage.setItem('imagginary_onboarded', '1'); setShowWelcome(false); setWelcomeDismissible(false); }}
        />
      )}
      <TitleBar
        projectTitle={project.title}
        serviceStatus={shownStatus}
        onNewProject={() => { void handleNewProject(); }}
        onRenameProject={(title) => setProject((prev) => ({ ...prev, title, updatedAt: Date.now() }))}
        onSaveProject={() => { void handleSave(); }}
        onLoadProject={handleLoad}
        onGenerateAnimatic={handleGenerateAnimatic}
        onExportMotionComic={handleExportMotionComic}
        onOpenScriptReader={() => setShowScriptReader(true)}
        onSetup={() => { setShowWelcome(true); setWelcomeDismissible(true); }}
        onOpenSettings={() => setShowSettings(true)}
        onExportPDF={handleExportPDF}
        onExportXML={handleExportXML}
        isSaving={isSaving}
        isExporting={isExporting}
        exportProgress={exportProgress}
        isPro={isPro}
        isStudio={licenseService.isStudio()}
        currentTier={currentTier}
        tierAccent={tierAccent}
        onActivateLicense={() => setShowActivateLicense(true)}
        onUpgradeToStudio={() => { licenseService.openCheckout('studio'); }}
        isExportingMotionComic={isExportingMotionComic}
        motionComicProgress={motionComicProgress}
        hasMotionClips={hasMotionClips}
        isSharedSession={isSharedSession}
        onStartSharedSession={startSharedSession}
        onCopyInviteLink={handleCopyInviteLink}
        sharedStudioConfigured={sharedStudioService.isConfigured()}
      />

      {isSharedSession && (
        <SharedStudioPanel
          users={sessionUsers}
          connectionStatus={sharedStudioConnectionStatus}
          missingPictures={missingPictures(project).length}
          onInvite={() => setShowShareModal(true)}
          onLeave={handleLeaveSharedSession}
        />
      )}

      {showShareModal && (
        <ShareProjectModal
          projectId={project.id}
          onClose={() => setShowShareModal(false)}
        />
      )}

      {showSharedStudioOnboarding && (
        <SharedStudioOnboarding
          onClose={() => setShowSharedStudioOnboarding(false)}
          onConfigured={() => {
            setShowSharedStudioOnboarding(false);
            void joinShared(project.id);
          }}
        />
      )}

      {invite?.needsKey && (
        <SharedStudioOnboarding
          inviteUrl={invite.supabaseUrl ?? ''}
          onClose={() => setInvite(null)}
          onConfigured={() => {
            if (invite.hasWork) setInvite({ ...invite, needsKey: false });
            else void joinShared(invite.projectId);
          }}
        />
      )}

      {isSharedSession && sharedStudioService.isLoading() && (
        <WaitingForTeam someoneHere={sessionUsers.length > 0} onCancel={() => { void handleLeaveSharedSession(); }} />
      )}

      {invite && !invite.needsKey && (
        <OpenInvite
          title={project.title}
          onSave={async () => { if (await handleSave()) void joinShared(invite.projectId); }}
          onDiscard={() => { void window.electronAPI?.clearUnsaved?.(); void joinShared(invite.projectId); }}
          onClose={() => setInvite(null)}
        />
      )}

      {showScriptReader && (
        <ScriptReader
          characters={project.characters}
          canRead={isPro || serviceStatus.ollama === 'connected'}
          onGenerate={handleScriptGenerate}
          onStop={stopJobs}
          onClose={() => setShowScriptReader(false)}
        />
      )}

      {showStylePicker && (
        <StylePicker
          currentStyle={project.style}
          currentAspectRatioId={project.aspectRatioId}
          onApply={(style) => setProject((prev) => ({ ...prev, style, updatedAt: Date.now() }))}
          onApplyAspectRatio={(id) => setProject((prev) => ({ ...prev, aspectRatioId: id, updatedAt: Date.now() }))}
          onClose={() => setShowStylePicker(false)}
          isStudio={licenseService.isStudio()}
          onOpenLoraTrainer={() => { setShowStylePicker(false); setShowLoraTrainer(true); }}
          customStylesKey={customStylesLoaded}
        />
      )}

      {showLoraTrainer && licenseService.isStudio() && (
        <LoRATrainer
          onClose={() => setShowLoraTrainer(false)}
          onStyleCreated={(style) => {
            setCustomStylesLoaded((prev) => !prev);
            if (style.trainingStatus === 'training') followTraining(style);
          }}
          onUse={(style) => setProject((prev) => ({ ...prev, style, updatedAt: Date.now() }))}
        />
      )}

      <UpdateBar beforeRestart={saveForRestart} />

      <div className="flex flex-1 min-h-0">
        {/* Left sidebar */}
        <div className="w-60 shrink-0 flex flex-col bg-gray-950 border-r border-gray-800 min-h-0">
          <div className="px-3 py-2.5 border-b border-gray-800">
            <input
              type="text"
              value={project.title}
              onChange={(e) => setProject((prev) => ({ ...prev, title: e.target.value, updatedAt: Date.now() }))}
              className="w-full bg-transparent text-sm font-semibold text-gray-200 outline-none focus:text-white truncate"
            />
          </div>

          {/* Style + Aspect Ratio indicator */}
          <div className="px-3 py-1.5 border-b border-gray-800 flex items-center justify-between">
            <div className="flex items-center gap-1.5 min-w-0">
              <svg className="w-3 h-3 text-gray-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/>
                <circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/>
                <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>
              </svg>
              <div className="min-w-0">
                <div className="text-[11px] text-gray-400 truncate">
                  {activePanel?.styleProfileId
                    ? (customStyleService.getStyleById(activePanel.styleProfileId)?.name ?? project.style.name)
                    : project.style.name}
                </div>
                <div className="text-[10px] text-gray-600">
                  {safeGetAspectRatio(project.aspectRatioId ?? DEFAULT_ASPECT_RATIO_ID, licenseService.isStudio()).label}
                </div>
              </div>
            </div>
            <button
              onClick={() => setShowStylePicker(true)}
              className="text-[10px] text-imagginary-600 hover:text-imagginary-400 transition-colors shrink-0 ml-1"
            >
              Change
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
            <PanelList
              panels={project.panels}
              activePanelId={activePanelId}
              onSelectPanel={setActivePanelId}
              onAddPanel={addPanel}
              onDeletePanel={deletePanel}
              onReorderPanels={reorderPanels}
              tierAccent={tierAccent}
            />
          </div>

          <div className="border-t border-gray-800 shrink-0">
            <CharacterLibrary
              characters={project.characters}
              onCreateCharacter={handleCreateCharacter}
              onDeleteCharacter={deleteCharacter}
              generationProgress={charProgress}
            />
          </div>
        </div>

        {/* Center */}
        <div className="flex-1 flex flex-col min-h-0 min-w-0">
          {isPro && serviceStatus.comfyui === 'connected' && !proModelInstalled && !modelMissing && !proBannerHidden && (
            <div className="mx-3 mt-2 shrink-0 bg-amber-900/30 border border-amber-700 rounded-lg p-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-amber-300">
                  ✦ Optional: RealVisXL V4.0 for local generation (offline / no credits)
                </p>
                {!proModelDownloading ? (
                  <button
                    onClick={async () => {
                      if (!window.electronAPI) return;
                      setProModelDownloading(true);
                      setProModelPct(0);
                      const cleanup = window.electronAPI.onProModelProgress((data) => {
                        setProModelPct(data.pct);
                      });
                      const result = await window.electronAPI.downloadProModel();
                      cleanup();
                      setProModelDownloading(false);
                      if (result.success) setProModelInstalled(true);
                    }}
                    className="text-xs bg-amber-700 hover:bg-amber-600 text-white px-3 py-1 rounded shrink-0"
                  >
                    Download (6.5GB)
                  </button>
                ) : (
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="w-32 bg-amber-900 rounded-full h-1.5">
                      <div
                        className="bg-amber-400 h-1.5 rounded-full transition-all"
                        style={{ width: `${proModelPct}%` }}
                      />
                    </div>
                    <span className="text-xs text-amber-400">{Number(proModelPct).toFixed(1)}%</span>
                  </div>
                )}
              </div>
              <p className="text-xs text-gray-500 mt-1">Cloud panels already work. This is only for drawing offline.{' '}
                <button onClick={() => { localStorage.setItem('proModelBannerHidden', '1'); setProBannerHidden(true); }} className="underline hover:text-gray-300">Hide</button>
              </p>
            </div>
          )}
          <PanelViewer
            panel={activePanel}
            progress={progress}
            effectiveAspectRatio={effectiveAspectRatio}
            onInpaintEdit={handleInpaintEdit}
            onBestQuality={project.style?.loraUrl ? undefined : handleBestQuality}
            onUndoEdit={handleUndoEdit}
            onAnimatePanel={handleAnimatePanel}
            onClearMotion={handleClearMotion}
            onRemoveVoice={handleRemoveVoice}
            onRestoreRevision={handleRestoreRevision}
            onUpgrade={() => setShowActivateLicense(true)}
            onOpenPoseEditor={() => setShowPoseEditor(true)}
            onOpenMotionLibrary={() => setShowMotionLibrary(true)}
            onOpenVideoTransfer={() => setShowVideoTransfer(true)}
            onOpenVoiceStudio={() => {
              if (activePanelId && isPanelGenerating(activePanelId)) return;
              setShowVoiceStudio(true);
            }}
            onClearError={() => setProgress(null)}
            onCancel={isPoseGenerating ? handleCancelPose : stopJobs}
            onOpenSettings={() => setShowSettings(true)}
            onBuyCredits={() => setShowActivateLicense(true)}
            onOpenRules={() => setShowRules(true)}
            comfyuiConnected={serviceStatus.comfyui === 'connected'}
            wanModelAvailable={wanModelAvailable}
            wanModelWarning={wanModelWarning}
            isPro={isPro}
            tierAccent={tierAccent}
            onCursorMove={isSharedSession ? handleCursorMove : undefined}
            collaboratorCursors={isSharedSession ? collaboratorCursors : undefined}
          />
          {showLocalBar && (
            <div className="px-6 pt-3 shrink-0 bg-gray-950/80">
              <LocalSetupBar drawing={faster ?? drawing} setup={setup} onHide={() => setLocalBarHidden(true)} />
            </div>
          )}
          <ShotInput
            value={shotInput}
            onChange={setShotInput}
            onGenerate={handleGenerate}
            onOptionsChange={setShotConstraints}
            isGenerating={activePanelId ? isPanelGenerating(activePanelId) : false}
            disabled={false}
            isPro={isPro}
            estimatedSeconds={isPro ? null : estimatedGenerationSeconds}
            onUpgradeClick={() => setShowActivateLicense(true)}
            onOpenRules={() => setShowRules(true)}
          />
        </div>

        {/* Right sidebar */}
        <div className="shrink-0 border-l border-gray-800 overflow-hidden" style={{ width: '280px' }}>
          <RightSidebar
            panel={activePanel}
            characters={project.characters}
            projectAspectRatioId={project.aspectRatioId}
            ownStyle={!!project.style?.loraUrl}
            onUpdatePanel={handleUpdatePanel}
            onUpdateStructuredPrompt={handleUpdateStructuredPrompt}
            onGenerate={handleRegenerate}
            onRegenerate={handleRegenerate}
            onExportPanel={handleExportPanel}
            onExportPanelWithVoice={activePanel?.voicePath && activePanel?.generatedImagePath ? handleExportPanelWithVoice : undefined}
            isGenerating={activePanelId ? isPanelGenerating(activePanelId) : false}
          />
        </div>
      </div>

      {/* Phase 6B — Pose Editor modal */}
      {showPoseEditor && activePanel && (
        <PoseEditor
          panel={activePanel}
          isPro={isPro}
          isGenerating={isPoseGenerating}
          onGenerate={handleGeneratePoseAnimation}
          needsModel={poseNeedsModel}
          onModelInstalled={() => setPoseNeedsModel(false)}
          onUpgrade={() => { setShowPoseEditor(false); setShowActivateLicense(true); }}
          onClose={() => setShowPoseEditor(false)}
        />
      )}

      {/* Phase 6C — Motion Library modal */}
      {showMotionLibrary && activePanel && (
        <MotionLibrary
          panel={activePanel}
          isPro={isPro}
          onApply={handleApplyMotionClip}
          onUseOwnVideo={() => { setShowMotionLibrary(false); setShowVideoTransfer(true); }}
          onOpenSettings={() => { setShowMotionLibrary(false); setShowSettings(true); }}
          onClose={() => setShowMotionLibrary(false)}
          onUpgrade={() => setShowActivateLicense(true)}
        />
      )}

      {/* Phase 6E — Video Transfer modal */}
      {showVideoTransfer && activePanel && (
        <VideoTransfer
          panel={activePanel}
          isPro={isPro}
          onComplete={handleVideoTransferComplete}
          onOpenSettings={() => { setShowVideoTransfer(false); setShowSettings(true); }}
          onClose={() => setShowVideoTransfer(false)}
          onUpgrade={() => setShowActivateLicense(true)}
        />
      )}

      {/* Phase 15 — Voice Studio modal */}
      {showVoiceStudio && activePanel && (
        <VoiceStudio
          panel={activePanel}
          characters={project.characters}
          isPro={isPro}
          isStudio={licenseService.isStudio()}
          isVoiceGenerating={isVoiceGenerating(activePanel.id)}
          onUpgrade={() => { setShowVoiceStudio(false); setShowActivateLicense(true); }}
          onComplete={handleVoiceComplete}
          onLipSyncComplete={handleLipSyncComplete}
          onClose={() => setShowVoiceStudio(false)}
          onVoiceGenerationStart={(panelId) => setVoiceGenerating(panelId, 'generating')}
          onVoiceGenerationEnd={(panelId) => setVoiceGenerating(panelId, 'idle')}
        />
      )}

      {/* Settings modal */}
      {showSettings && (
        <SettingsModal
          isPro={isPro}
          isStudio={licenseService.isStudio()}
          drawing={drawing}
          setup={setup}
          onOpenRules={() => setShowRules(true)}
          onOpenPrivacy={() => setShowPrivacy(true)}
          onClose={() => setShowSettings(false)}
        />
      )}

      {/* License activation modal */}
      {showActivateLicense && (
        <ActivateLicense
          currentLicense={license}
          onLicenseChange={() => {
            setLicense(licenseService.getLicense());
            telemetryService.track('license_activated', { tier: licenseService.getTier() });
          }}
          onOpenPrivacy={() => setShowPrivacy(true)}
          onClose={() => setShowActivateLicense(false)}
        />
      )}

      {isPro && !showWelcome && <AgeDialog />}
      {askUnsaved && <UnsavedDialog onAnswer={askUnsaved} />}
      <LocalQuestionDialog onOpenRules={() => setShowRules(true)} onBuyCredits={() => setShowActivateLicense(true)} />
      {showRules && <ContentRulesModal onClose={() => setShowRules(false)} />}
      {showPrivacy && <PrivacyModal onClose={() => setShowPrivacy(false)} />}

      {removed?.projectId === project.id && (
        <div className="fixed bottom-16 right-4 flex items-center gap-3 bg-gray-900/95 border border-gray-700 text-gray-200 text-xs px-4 py-2 rounded-lg z-50">
          {removed.text}
          <button onClick={() => { removed.putBack(); setRemoved(null); }} className="font-semibold text-imagginary-400 hover:text-imagginary-300">Undo</button>
        </div>
      )}

      {/* First cloud generation toast — auto-dismisses after 4s */}
      {cloudToast && (
        <div className="pointer-events-none fixed bottom-4 right-4 bg-gray-900/95 border border-amber-700/60 text-amber-300 text-xs px-4 py-2 rounded-lg z-50 max-w-sm">
          {cloudToast}
        </div>
      )}

      {/* Export error toast — auto-dismisses after 5s */}
      {exportError && (
        <div className="pointer-events-none fixed bottom-4 right-4 bg-red-900/90 border border-red-700 text-red-200 text-xs px-4 py-2 rounded-lg z-50 max-w-sm">
          {exportError}
        </div>
      )}

      {/* Project load error toast */}
      {loadError && (
        <div
          className="fixed bottom-4 right-4 bg-red-900/90 border border-red-700 text-red-200 text-xs px-4 py-2 rounded-lg z-50 max-w-sm cursor-pointer"
          onClick={() => setLoadError(null)}
        >
          {loadError}
        </div>
      )}
    </div>
  );
}
