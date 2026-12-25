/**
 * Gives a panel a spoken line.
 *
 * The online voices (edge-tts) are free but unofficial, so they can stop working at any
 * time. When they do, the computer's built-in voices speak instead.
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  X, Play, Pause, Download, Upload, Loader2, Mic,
  CheckCircle, AlertCircle, Lock, Volume2, Globe, ChevronDown, ChevronUp, Search, Trash2,
} from 'lucide-react';
import { Character, Panel } from '../types';
import { VoiceProfile, EdgeVoice, VoiceEngineStatus, voiceService } from '../services/VoiceService';
import { lipSyncService, audioSeconds, fileUrl } from '../services/LipSyncService';
import { licenseService, creditCost } from '../services/LicenseService';
import { VOICE_CLONING } from '../../supabase/functions/_shared/pricing';
import { isCanceled } from '../services/CloudService';
import { useEscape } from '../hooks/useEscape';

// ── Types ─────────────────────────────────────────────────────────────────────

interface VoiceStudioProps {
  panel: Panel;
  characters: Character[];
  isPro: boolean;
  isStudio?: boolean;
  /** App-level lock — true when this panel's voice is generating (survives modal remount) */
  isVoiceGenerating?: boolean;
  onComplete: (wavPath: string, characterId: string | null) => void;
  onLipSyncComplete: (videoData: string) => void;
  onUpgrade: () => void;
  onClose: () => void;
  onVoiceGenerationStart?: (panelId: string) => void;
  onVoiceGenerationEnd?: (panelId: string) => void;
}

/** Languages a cloned voice can speak. */
const CLONE_LANGUAGES: [string, string][] = [
  ['en-US', 'English'], ['hi-IN', 'Hindi'], ['es-ES', 'Spanish'], ['fr-FR', 'French'], ['de-DE', 'German'],
  ['pt-BR', 'Portuguese'], ['it-IT', 'Italian'], ['ja-JP', 'Japanese'], ['ko-KR', 'Korean'], ['zh-CN', 'Chinese'],
];

// ── Language grouping ─────────────────────────────────────────────────────────

const LANG_GROUPS: Record<string, string[]> = {
  'English': ['en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN', 'en-IE', 'en-NZ', 'en-ZA', 'en-HK', 'en-SG', 'en-PH', 'en-KE', 'en-NG', 'en-TZ'],
  'Indian Languages': ['hi-IN', 'ta-IN', 'te-IN', 'ml-IN', 'kn-IN', 'mr-IN', 'gu-IN', 'bn-IN', 'ur-IN'],
  'European': ['de-DE', 'de-AT', 'de-CH', 'fr-FR', 'fr-BE', 'fr-CA', 'fr-CH', 'es-ES', 'es-MX', 'es-US', 'it-IT', 'pt-BR', 'pt-PT', 'nl-NL', 'nl-BE', 'pl-PL', 'ru-RU', 'sv-SE', 'nb-NO', 'da-DK', 'fi-FI', 'cs-CZ', 'ro-RO', 'sk-SK', 'hu-HU', 'hr-HR', 'uk-UA', 'bg-BG', 'el-GR', 'tr-TR', 'ca-ES'],
  'Asian': ['zh-CN', 'zh-HK', 'zh-TW', 'ja-JP', 'ko-KR', 'id-ID', 'th-TH', 'vi-VN', 'ms-MY', 'fil-PH'],
  'Middle East & Africa': ['ar-SA', 'ar-EG', 'ar-AE', 'he-IL', 'fa-IR', 'ur-PK', 'sw-KE', 'af-ZA', 'am-ET', 'so-SO'],
  'Other': [],
};

function getLocaleGroup(locale: string): string {
  for (const [group, locales] of Object.entries(LANG_GROUPS)) {
    if (group === 'Other') continue;
    if (locales.some((l) => locale.startsWith(l.split('-').slice(0, 2).join('-')))) return group;
  }
  return 'Other';
}

// ── Helper: flag emoji from locale ───────────────────────────────────────────

function localeFlag(locale: string): string {
  const country = locale.split('-')[1] ?? '';
  if (!country || country.length !== 2) return '🌐';
  return country.toUpperCase().replace(/./g, (c) => String.fromCodePoint(c.charCodeAt(0) + 0x1f1a5));
}

// ── Style tag pill ────────────────────────────────────────────────────────────

function Tag({ label }: { label: string }) {
  return (
    <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-gray-700 text-gray-400 uppercase tracking-wide">
      {label}
    </span>
  );
}

// ── Featured voice card ───────────────────────────────────────────────────────

function VoiceCard({
  profile,
  selected,
  onSelect,
  onPreview,
  isPreviewing,
}: {
  profile: VoiceProfile;
  selected: boolean;
  onSelect: () => void;
  onPreview: () => void;
  isPreviewing: boolean;
}) {
  return (
    <div
      onClick={onSelect}
      className={`relative rounded-lg border p-3 cursor-pointer transition-all ${
        selected
          ? 'border-imagginary-500 bg-imagginary-900/20 ring-1 ring-imagginary-500/30'
          : 'border-gray-700 bg-gray-900 hover:border-gray-600 hover:bg-gray-800/60'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-sm">{localeFlag(profile.language)}</span>
            <p className="text-xs font-semibold text-gray-100 truncate">{profile.name}</p>
          </div>
          <p className="text-[10px] text-gray-500 mt-0.5 leading-relaxed line-clamp-2">{profile.description}</p>
          <div className="flex flex-wrap gap-1 mt-1.5">
            <Tag label={profile.gender} />
            <Tag label={profile.language} />
          </div>
        </div>
        <button
          onClick={(e) => { e.stopPropagation(); onPreview(); }}
          className="shrink-0 w-7 h-7 flex items-center justify-center rounded-full bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-white transition-colors"
          title="Preview voice"
        >
          {isPreviewing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
        </button>
      </div>
      {selected && <div className="absolute top-1.5 right-10 w-2 h-2 rounded-full bg-imagginary-500" />}
    </div>
  );
}

// ── Browser voice row ─────────────────────────────────────────────────────────

function BrowserRow({
  voice,
  isSelected,
  isPreviewing,
  onSelect,
  onPreview,
}: {
  voice: EdgeVoice;
  isSelected: boolean;
  isPreviewing: boolean;
  onSelect: () => void;
  onPreview: () => void;
}) {
  return (
    <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-all cursor-pointer ${
      isSelected ? 'border-imagginary-500/60 bg-imagginary-900/15' : 'border-transparent hover:bg-gray-800/50'
    }`} onClick={onSelect}>
      <span className="text-base shrink-0">{localeFlag(voice.locale)}</span>
      <div className="flex-1 min-w-0">
        <p className="text-xs text-gray-200 truncate">{voice.name}</p>
        <p className="text-[10px] text-gray-600">{voice.locale} · {voice.gender}</p>
      </div>
      {isSelected && <CheckCircle className="w-3.5 h-3.5 text-imagginary-400 shrink-0" />}
      <button
        onClick={(e) => { e.stopPropagation(); onPreview(); }}
        className="shrink-0 w-6 h-6 flex items-center justify-center rounded-full bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-white transition-colors"
        title="Preview"
      >
        {isPreviewing ? <Pause className="w-2.5 h-2.5" /> : <Play className="w-2.5 h-2.5" />}
      </button>
    </div>
  );
}

// ── Progress bar ──────────────────────────────────────────────────────────────

function ProgressBar({ pct, label }: { pct: number; label: string }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[10px] text-gray-500">
        <span>{label}</span>
        <span>{Math.round(pct)}%</span>
      </div>
      <div className="h-1.5 rounded-full bg-gray-800 overflow-hidden">
        <div className="h-full rounded-full bg-imagginary-500 transition-all duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

/** The result stands below the edge of the window, so it is brought into view when it appears. */
const showResult = (box: HTMLDivElement | null) => box?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

export default function VoiceStudio({
  panel,
  characters,
  isPro,
  isStudio = false,
  isVoiceGenerating = false,
  onComplete,
  onLipSyncComplete,
  onUpgrade,
  onClose,
  onVoiceGenerationStart,
  onVoiceGenerationEnd,
}: VoiceStudioProps) {
  useEscape(onClose);
  const [engine, setEngine] = useState<VoiceEngineStatus | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);
  const [installMessage, setInstallMessage] = useState('');
  const [usedBuiltIn, setUsedBuiltIn] = useState(false);

  // Featured voices (from index.json)
  const [voices, setVoices] = useState<VoiceProfile[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState<string | null>(null);
  // Tracks which edgeVoice name is "active" for generation (may come from browser)
  const [activeEdgeVoice, setActiveEdgeVoice] = useState<string | null>(null);
  const [activeVoiceLabel, setActiveVoiceLabel] = useState<string>('');

  const [previewingId, setPreviewingId] = useState<string | null>(null); // voice name or profile id

  // Voice browser
  const [showBrowser, setShowBrowser] = useState(false);
  const [allVoices, setAllVoices] = useState<EdgeVoice[]>([]);
  const [browserSearch, setBrowserSearch] = useState('');
  const [browserLang, setBrowserLang] = useState('All');
  const [browserGender, setBrowserGender] = useState('All');

  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(
    panel.voiceCharacterId ?? (panel.characters[0] ?? null),
  );
  const [dialogue, setDialogue] = useState('');
  const [genState, setGenState] = useState<'idle' | 'generating' | 'done' | 'error'>('idle');
  const [genProgress, setGenProgress] = useState(0);
  const [genError, setGenError] = useState<string | null>(null);
  const [generatedWavPath, setGeneratedWavPath] = useState<string | null>(panel.voicePath ?? null);
  const [isPlayingResult, setIsPlayingResult] = useState(false);

  // Active voice profile (full object for generate routing)
  const [activeVoiceProfile, setActiveVoiceProfile] = useState<VoiceProfile | null>(null);

  // Studio: voice cloning
  const [cloneFile, setCloneFile] = useState<File | null>(null);
  const [cloneName, setCloneName] = useState('');
  const [isCloning, setIsCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [cloneProvider, setCloneProvider] = useState<'cartesia' | 'elevenlabs' | null>(null);
  const [cloneLanguage, setCloneLanguage] = useState('en-US');

  // Lip sync
  const [voiceSeconds, setVoiceSeconds] = useState<number | null>(null);
  const [isGeneratingLipSync, setIsGeneratingLipSync] = useState(false);
  const [lipSyncProgress, setLipSyncProgress] = useState({ pct: 0, message: '' });
  const [lipSyncError, setLipSyncError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const cloneInputRef = useRef<HTMLInputElement>(null);
  const generatingRef = useRef(false);
  const selectingRef = useRef(false);

  // ── Boot ────────────────────────────────────────────────────────────────────

  useEffect(() => {
    voiceService.checkEngine().then(setEngine);
    window.electronAPI?.checkVoiceCloneProviders?.().then((r) => setCloneProvider(r?.preferred ?? null));
  }, []);

  // Lip sync is charged by the second, so its price needs the length of the line
  useEffect(() => {
    let current = true;
    setVoiceSeconds(null);
    if (panel.voicePath) audioSeconds(panel.voicePath).then((seconds) => { if (current) setVoiceSeconds(seconds); });
    return () => { current = false; };
  }, [panel.voicePath]);

  useEffect(() => {
    voiceService.getAvailableVoices().then(async (v) => {
      // Merge persisted custom voices
      const customResult = await window.electronAPI?.getCustomVoices?.();
      const customVoices: VoiceProfile[] = customResult?.voices ?? [];
      const existingIds = new Set(v.map((p: VoiceProfile) => p.id));
      const merged = [...v, ...customVoices.filter(c => !existingIds.has(c.id))];
      setVoices(merged);
      if (merged.length > 0 && !selectedVoiceId) {
        setSelectedVoiceId(merged[0].id);
        setActiveEdgeVoice(merged[0].edgeVoice);
        setActiveVoiceLabel(merged[0].name);
        setActiveVoiceProfile(merged[0]);
      }
    });
  }, []);

  // Load full catalogue when browser opens for the first time
  useEffect(() => {
    if (showBrowser && allVoices.length === 0) {
      voiceService.getAllEdgeVoices().then(setAllVoices);
    }
  }, [showBrowser]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
        audioRef.current = null;
      }
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current.src = '';
        previewAudioRef.current = null;
      }
    };
  }, []);

  // Reset generation state when switching panels so stale errors don't show on re-open
  useEffect(() => {
    setGenState('idle');
    setGenError(null);
  }, [panel.id]);

  // ── Install ─────────────────────────────────────────────────────────────────

  const handleInstall = useCallback(async () => {
    setIsInstalling(true);
    setInstallMessage('Starting…');
    try {
      await voiceService.installEngine(setInstallMessage);
      setInstallMessage('');
      setEngine(await voiceService.checkEngine());
    } catch (err) {
      setInstallMessage(err instanceof Error ? err.message : 'The online voices could not be installed');
    } finally {
      setIsInstalling(false);
    }
  }, []);

  // ── Preview any edge-tts voice by name ─────────────────────────────────────

  const handlePreviewEdgeVoice = useCallback(async (edgeVoice: string, trackingKey: string, gender?: string) => {
    if (previewingId === trackingKey) {
      previewAudioRef.current?.pause();
      setPreviewingId(null);
      return;
    }
    previewAudioRef.current?.pause();
    setPreviewingId(trackingKey);
    try {
      const audio = new Audio(fileUrl(await voiceService.previewVoice(edgeVoice, gender)));
      previewAudioRef.current = audio;
      audio.onended = () => setPreviewingId(null);
      await audio.play();
    } catch (err) {
      setPreviewingId(null);
      // Pausing or picking another sample while one loads is not a problem
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setGenError(err instanceof Error ? err.message : 'This voice could not be played');
        setGenState('error');
      }
    }
  }, [previewingId]);

  // ── Select featured profile ─────────────────────────────────────────────────

  const handleSelectProfile = useCallback((profile: VoiceProfile) => {
    if (selectingRef.current) return;
    selectingRef.current = true;
    setSelectedVoiceId(profile.id);
    setActiveEdgeVoice(profile.edgeVoice || null);
    setActiveVoiceLabel(profile.name);
    setActiveVoiceProfile(profile);
    requestAnimationFrame(() => { selectingRef.current = false; });
  }, []);

  // ── Select voice from browser ───────────────────────────────────────────────

  const handleSelectBrowserVoice = useCallback((voice: EdgeVoice) => {
    if (selectingRef.current) return;
    selectingRef.current = true;
    setSelectedVoiceId(null); // deselect featured
    setActiveEdgeVoice(voice.name);
    setActiveVoiceLabel(voice.name);
    setActiveVoiceProfile({
      id: voice.name, name: voice.name, description: '', language: voice.locale, edgeVoice: voice.name,
      gender: voice.gender.toLowerCase() === 'female' ? 'female' : 'male',
    });
    requestAnimationFrame(() => { selectingRef.current = false; });
  }, []);

  // ── Browser filter ──────────────────────────────────────────────────────────

  const filteredBrowserVoices = useMemo(() => {
    if (allVoices.length === 0) return [];
    const search = browserSearch.toLowerCase();
    return allVoices.filter((v) => {
      if (browserGender !== 'All' && v.gender.toLowerCase() !== browserGender.toLowerCase()) return false;
      if (browserLang !== 'All') {
        const group = getLocaleGroup(v.locale);
        if (group !== browserLang) return false;
      }
      if (search && !v.name.toLowerCase().includes(search) && !v.locale.toLowerCase().includes(search)) return false;
      return true;
    });
  }, [allVoices, browserSearch, browserLang, browserGender]);

  // ── Generate ────────────────────────────────────────────────────────────────

  const handleGenerate = useCallback(async () => {
    if (!dialogue.trim() || !activeVoiceProfile || isVoiceGenerating || generatingRef.current) return;
    generatingRef.current = true;
    setGenState('generating');
    setGenProgress(0);
    setGenError(null);
    onVoiceGenerationStart?.(panel.id);

    try {
      const { path, builtIn } = await voiceService.generateVoice(dialogue.trim(), activeVoiceProfile, setGenProgress);
      setGeneratedWavPath(path);
      setUsedBuiltIn(builtIn);
      setGenState('done');
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Generation failed');
      setGenState('error');
    } finally {
      generatingRef.current = false;
      onVoiceGenerationEnd?.(panel.id);
    }
  }, [activeVoiceProfile, dialogue, isVoiceGenerating, panel.id, onVoiceGenerationStart, onVoiceGenerationEnd]);

  // ── Playback ────────────────────────────────────────────────────────────────

  const handlePlayResult = useCallback(() => {
    if (!generatedWavPath) return;
    if (isPlayingResult) {
      audioRef.current?.pause();
      setIsPlayingResult(false);
      return;
    }
    const audio = new Audio(fileUrl(generatedWavPath));
    audioRef.current = audio;
    audio.onended = () => setIsPlayingResult(false);
    audio.play();
    setIsPlayingResult(true);
  }, [generatedWavPath, isPlayingResult]);

  const handleDownload = useCallback(async () => {
    if (!generatedWavPath) return;
    const result = await window.electronAPI!.exportAudio(generatedWavPath);
    if (!result.success) { setGenError(result.error ?? 'The file could not be saved'); setGenState('error'); }
  }, [generatedWavPath]);

  const handleConfirm = useCallback(() => {
    if (!generatedWavPath) return;
    onComplete(generatedWavPath, selectedCharacterId);
  }, [generatedWavPath, selectedCharacterId, onComplete]);

  // ── Lip sync ────────────────────────────────────────────────────────────────

  const lipSyncCost = voiceSeconds !== null ? lipSyncService.cost(voiceSeconds) : null;
  const lipSyncTooLong = voiceSeconds !== null && voiceSeconds > lipSyncService.maxSeconds;

  async function handleGenerateLipSync() {
    if (!panel.voicePath || !panel.generatedImageData || isGeneratingLipSync) return;
    if (lipSyncCost !== null && !licenseService.hasCredits(lipSyncCost)) {
      setLipSyncError(`This needs ${lipSyncCost} credits and you have ${licenseService.getRemainingCredits()}.`);
      return;
    }
    setLipSyncError(null);
    setLipSyncProgress({ pct: 0, message: 'Starting…' });
    setIsGeneratingLipSync(true);
    try {
      onLipSyncComplete(await lipSyncService.generate(panel.generatedImageData, panel.voicePath, (pct, message) => setLipSyncProgress({ pct, message })));
    } catch (err) {
      if (!isCanceled(err)) setLipSyncError(err instanceof Error ? err.message : 'Lip sync failed');
    } finally {
      setIsGeneratingLipSync(false);
    }
  }

  // ── Voice clone ─────────────────────────────────────────────────────────────

  const handleClone = useCallback(async () => {
    if (!cloneFile || !cloneName.trim()) return;

    // Validate file
    const maxSize = 10 * 1024 * 1024;
    if (cloneFile.size > maxSize) {
      setCloneError('File too large — maximum 10MB per file');
      return;
    }
    const allowedTypes = ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'audio/x-m4a'];
    if (!allowedTypes.includes(cloneFile.type) && !/\.(mp3|wav|m4a|ogg)$/i.test(cloneFile.name)) {
      setCloneError('Unsupported format — use MP3, WAV, M4A, or OGG');
      return;
    }

    setIsCloning(true);
    setCloneError(null);
    try {
      const result = await voiceService.cloneVoice(window.electronAPI?.getPathForFile(cloneFile) ?? '', cloneName.trim(), cloneLanguage.slice(0, 2));
      const profile: VoiceProfile = {
        id: `${result.provider}-${result.voiceId}`,
        name: result.name,
        description: '',
        gender: 'male',
        language: cloneLanguage,
        edgeVoice: '',
        isCustom: true,
        tier: 'studio',
        provider: result.provider,
        elevenLabsVoiceId: result.provider === 'elevenlabs' ? result.voiceId : undefined,
        cartesiaVoiceId:   result.provider === 'cartesia'   ? result.voiceId : undefined,
      };
      const saved = await window.electronAPI?.saveCustomVoice?.({ voice: profile });
      if (!saved?.success) throw new Error(saved?.error ?? 'The voice was made but could not be saved');
      setVoices((prev) => [...prev, profile]);
      handleSelectProfile(profile);
      setCloneFile(null);
      setCloneName('');
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : 'Cloning failed');
    } finally {
      setIsCloning(false);
    }
  }, [cloneFile, cloneName, cloneLanguage, handleSelectProfile]);

  const handleDeleteCustomVoice = useCallback(async (voiceId: string) => {
    await window.electronAPI?.deleteCustomVoice?.({ voiceId });
    setVoices((prev) => prev.filter(v => v.id !== voiceId));
    if (activeVoiceProfile?.id === voiceId) {
      setActiveVoiceProfile(null);
      setActiveEdgeVoice(null);
      setSelectedVoiceId(null);
    }
  }, [activeVoiceProfile]);

  // ── Community gate ───────────────────────────────────────────────────────────

  if (!isPro) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        tabIndex={-1}
      >
        <div
          className="relative bg-gray-900 border border-gray-800 rounded-xl p-8 max-w-sm w-full mx-4 text-center"
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={onClose} className="absolute top-4 right-4 text-gray-500 hover:text-gray-300 transition-colors">
            <X className="w-4 h-4" />
          </button>
          <Lock className="w-10 h-10 text-imagginary-500/60 mx-auto mb-4" />
          <p className="text-base font-semibold text-gray-100 mb-2">Voice Studio — Pro Feature</p>
          <p className="text-sm text-gray-500 mb-6">
            Give your characters a voice, with lip sync and 300+ voices in many languages.
            {VOICE_CLONING && 'Voice cloning is part of Studio.'}
          </p>
          <button onClick={onUpgrade} className="px-5 py-2.5 bg-imagginary-500 hover:bg-imagginary-400 text-black text-sm font-semibold rounded-lg transition-colors">
            Upgrade to Pro — $19/month
          </button>
        </div>
      </div>
    );
  }

  const featured = voices.filter((v) => !v.isCustom);
  const isCloned = !!activeVoiceProfile?.isCustom;
  // Voices made earlier with the user's own ElevenLabs key keep working.
  const ownVoices = voices.filter((v) => v.isCustom && (VOICE_CLONING || v.provider === 'elevenlabs'));

  // ── Main UI ──────────────────────────────────────────────────────────────────

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-gray-950 border border-gray-800 rounded-xl shadow-2xl flex flex-col w-full max-w-3xl max-h-[90vh] mx-4 overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-800 shrink-0">
          <div className="flex items-center gap-2">
            <Mic className="w-4 h-4 text-imagginary-400" />
            <span className="text-sm font-semibold text-gray-100">Voice Studio</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-imagginary-900/40 text-imagginary-400 border border-imagginary-800/40 font-medium uppercase tracking-wide">Pro</span>
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300 transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto min-h-0">

          {engine === null ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-6 h-6 text-gray-500 animate-spin" />
            </div>
          ) : (
            <div className="p-5 space-y-5">

              {/* ── Online voices missing or out of date ── */}
              {!engine.online && (
                <div className="flex items-center gap-3 rounded-lg border border-gray-800 bg-gray-900/50 px-4 py-3">
                  <Globe className="w-4 h-4 text-gray-500 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-gray-300">
                      Your computer's built-in voices will speak.{' '}
                      {engine.needsUpdate ? 'The online voices need an update.' : 'Add 300+ online voices for free (about 5 MB).'}
                    </p>
                    {installMessage && <p className="text-[10px] text-gray-500 mt-0.5 break-words">{installMessage}</p>}
                  </div>
                  <button
                    onClick={handleInstall}
                    disabled={isInstalling}
                    className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 disabled:opacity-50 transition-colors"
                  >
                    {isInstalling && <Loader2 className="w-3 h-3 animate-spin" />}
                    {engine.needsUpdate ? 'Update' : 'Add voices'}
                  </button>
                </div>
              )}

              {/* ── Featured Voices ─────────────────────────────────────────── */}
              <div>
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2.5">Featured Voices</p>
                {featured.length === 0 ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="w-5 h-5 text-gray-600 animate-spin" />
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                    {featured.map((v) => (
                      <VoiceCard
                        key={v.id}
                        profile={v}
                        selected={selectedVoiceId === v.id}
                        onSelect={() => handleSelectProfile(v)}
                        onPreview={() => handlePreviewEdgeVoice(v.edgeVoice, v.id, v.gender)}
                        isPreviewing={previewingId === v.id}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* ── Browse All Voices ───────────────────────────────────────── */}
              {engine.online && <div className="rounded-lg border border-gray-800 bg-gray-900/30 overflow-hidden">
                <button
                  onClick={() => setShowBrowser((b) => !b)}
                  className="w-full flex items-center justify-between px-4 py-3 text-xs font-semibold text-gray-400 hover:text-gray-200 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Globe className="w-3.5 h-3.5" />
                    Browse all 300+ voices
                    {activeEdgeVoice && !selectedVoiceId && (
                      <span className="ml-2 text-[10px] text-imagginary-400 font-normal">
                        Selected: {activeVoiceLabel}
                      </span>
                    )}
                  </div>
                  {showBrowser ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>

                {showBrowser && (
                  <div className="border-t border-gray-800 p-4 space-y-3">
                    {/* Filters */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="relative flex-1 min-w-36">
                        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-600" />
                        <input
                          value={browserSearch}
                          onChange={(e) => setBrowserSearch(e.target.value)}
                          placeholder="Search by name or locale…"
                          className="w-full pl-7 pr-3 py-1.5 bg-gray-800 border border-gray-700 rounded text-xs text-gray-200 placeholder-gray-600 outline-none focus:border-imagginary-500"
                        />
                      </div>
                      <select
                        value={browserLang}
                        onChange={(e) => setBrowserLang(e.target.value)}
                        className="bg-gray-800 border border-gray-700 rounded px-2.5 py-1.5 text-xs text-gray-300 outline-none focus:border-imagginary-500"
                      >
                        <option value="All">All languages</option>
                        {Object.keys(LANG_GROUPS).map((g) => <option key={g} value={g}>{g}</option>)}
                      </select>
                      <select
                        value={browserGender}
                        onChange={(e) => setBrowserGender(e.target.value)}
                        className="bg-gray-800 border border-gray-700 rounded px-2.5 py-1.5 text-xs text-gray-300 outline-none focus:border-imagginary-500"
                      >
                        <option value="All">All genders</option>
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                      </select>
                    </div>

                    {/* Voice list */}
                    {allVoices.length === 0 ? (
                      <div className="flex items-center justify-center py-6">
                        <Loader2 className="w-5 h-5 text-gray-600 animate-spin" />
                      </div>
                    ) : filteredBrowserVoices.length === 0 ? (
                      <p className="text-xs text-gray-600 text-center py-4">No voices match your filters.</p>
                    ) : (
                      <div className="max-h-64 overflow-y-auto space-y-0.5 pr-1">
                        {filteredBrowserVoices.map((v) => (
                          <BrowserRow
                            key={v.name}
                            voice={v}
                            isSelected={activeEdgeVoice === v.name}
                            isPreviewing={previewingId === v.name}
                            onSelect={() => handleSelectBrowserVoice(v)}
                            onPreview={() => handlePreviewEdgeVoice(v.name, v.name, v.gender.toLowerCase())}
                          />
                        ))}
                      </div>
                    )}
                    <p className="text-[10px] text-gray-700 text-right">
                      {filteredBrowserVoices.length} of {allVoices.length} voices
                    </p>
                  </div>
                )}
              </div>}

              {/* ── Dialogue ────────────────────────────────────────────────── */}
              <div className="space-y-3">
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Dialogue</p>

                {characters.length > 0 && (
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-gray-500 shrink-0">Speaking character</label>
                    <select
                      value={selectedCharacterId ?? ''}
                      onChange={(e) => setSelectedCharacterId(e.target.value || null)}
                      className="flex-1 bg-gray-800 border border-gray-700 focus:border-imagginary-500 rounded px-2.5 py-1.5 text-xs text-gray-200 outline-none"
                    >
                      <option value="">— no character —</option>
                      {characters.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                <textarea
                  value={dialogue}
                  onChange={(e) => setDialogue(e.target.value)}
                  placeholder="Write dialogue for this character…"
                  rows={4}
                  className="w-full bg-gray-800 border border-gray-700 focus:border-imagginary-500 rounded-lg px-3 py-2.5 text-sm text-gray-100 placeholder-gray-600 outline-none resize-none transition-colors"
                />

                <div className="flex items-center gap-3">
                  <button
                    onClick={handleGenerate}
                    disabled={!dialogue.trim() || !activeVoiceProfile || isVoiceGenerating || genState === 'generating'}
                    className="flex items-center gap-2 px-4 py-2 bg-imagginary-600 hover:bg-imagginary-500 text-black text-xs font-semibold rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {genState === 'generating'
                      ? <><Loader2 className="w-3 h-3 animate-spin" /> Generating…</>
                      : <><Volume2 className="w-3 h-3" /> Generate Voice</>}
                  </button>
                  {activeVoiceProfile && (
                    <p className="text-[10px] text-gray-600">
                      Using: <span className="text-gray-400">{activeVoiceLabel}</span>
                      {isCloned && activeVoiceProfile.provider !== 'elevenlabs' && dialogue.trim() && ` · credits: ${creditCost('voice', dialogue.trim().length / 150)}`}
                    </p>
                  )}
                </div>

                {genState === 'generating' && <ProgressBar pct={genProgress} label="Synthesising speech…" />}

                {genState === 'error' && genError && (
                  <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-950/30 border border-red-800/40">
                    <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                    <p className="text-xs text-red-300">{genError}</p>
                  </div>
                )}
              </div>

              {/* ── Result ──────────────────────────────────────────────────── */}
              {generatedWavPath && genState === 'done' && (
                <div ref={showResult} className="rounded-lg border border-gray-700 bg-gray-900 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-green-400" />
                    <p className="text-xs font-semibold text-gray-200">
                      {usedBuiltIn && engine.online ? 'Done, with a built-in voice: the online voices did not answer' : 'Voice generated'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button onClick={handlePlayResult} className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs text-gray-300 hover:text-white bg-gray-800 hover:bg-gray-700 transition-colors">
                      {isPlayingResult ? <><Pause className="w-3 h-3" /> Pause</> : <><Play className="w-3 h-3" /> Play</>}
                    </button>
                    <button onClick={handleDownload} className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs text-gray-300 hover:text-white bg-gray-800 hover:bg-gray-700 transition-colors">
                      <Download className="w-3 h-3" /> Save a copy
                    </button>
                    <button onClick={handleConfirm} className="ml-auto flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-semibold bg-imagginary-600 hover:bg-imagginary-500 text-black transition-colors">
                      <CheckCircle className="w-3 h-3" /> {panel.voicePath === generatedWavPath ? 'On the panel' : 'Use on this panel'}
                    </button>
                  </div>
                </div>
              )}

              {/* ── Studio: Cloned Voices list ───────────────────────────────── */}
              {isStudio && ownVoices.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Your Cloned Voices</p>
                  {ownVoices.map(voice => (
                    <div
                      key={voice.id}
                      className={`flex items-center justify-between px-3 py-2 rounded-lg cursor-pointer transition-colors ${
                        activeVoiceProfile?.id === voice.id
                          ? 'bg-violet-500/20 border border-violet-500/40'
                          : 'hover:bg-gray-800 border border-transparent'
                      }`}
                      onClick={() => handleSelectProfile(voice)}
                    >
                      <div className="flex items-center gap-2">
                        <Mic className="w-3 h-3 text-violet-400" />
                        <span className="text-sm text-white">{voice.name}</span>
                        <span className="text-[9px] text-violet-400 bg-violet-500/10 px-1.5 py-0.5 rounded-full">Cloned</span>
                      </div>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleDeleteCustomVoice(voice.id); }}
                        className="text-gray-600 hover:text-red-400 transition-colors p-1"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* ── Studio: Voice cloning ────────────────────────────────────── */}
              {VOICE_CLONING && isStudio && (
                <div className="rounded-lg border border-gray-800 bg-gray-900/50 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Clone a New Voice</p>
                    <span className="text-[9px] px-1 py-0.5 rounded bg-violet-900/30 text-violet-400 border border-violet-800/30 font-medium uppercase">Studio</span>
                  </div>
                  {cloneProvider ? (
                    <p className="text-[10px] text-gray-500">
                      Voice cloning via {cloneProvider === 'cartesia' ? 'Cartesia Sonic' : 'ElevenLabs'}
                      {cloneProvider === 'elevenlabs' ? ' (your API key)' : ''}
                    </p>
                  ) : (
                    <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
                      <p className="text-amber-400 text-[10px]">
                        Add your ElevenLabs key in Settings to clone voices with this build.
                      </p>
                    </div>
                  )}
                  <p className="text-[10px] text-gray-600">Upload a clear recording of one person speaking, without music. {cloneProvider === 'elevenlabs' ? 'One minute or more works best.' : 'The first 30 seconds are used.'}</p>
                  <input ref={cloneInputRef} type="file" accept=".mp3,.wav,.m4a,.ogg,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/x-m4a" className="hidden" onChange={(e) => setCloneFile(e.target.files?.[0] ?? null)} />
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => cloneInputRef.current?.click()}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs text-gray-400 hover:text-gray-200 bg-gray-800 hover:bg-gray-700 border border-gray-700 transition-colors"
                    >
                      <Upload className="w-3 h-3" />
                      {cloneFile ? cloneFile.name : 'Upload Voice Sample'}
                    </button>
                    {cloneFile && (
                      <>
                        <input
                          type="text"
                          value={cloneName}
                          onChange={(e) => setCloneName(e.target.value)}
                          placeholder="Voice name…"
                          className="flex-1 bg-gray-800 border border-gray-700 focus:border-imagginary-500 rounded px-2.5 py-1.5 text-xs text-gray-200 placeholder-gray-600 outline-none"
                        />
                        <select
                          value={cloneLanguage}
                          onChange={(e) => setCloneLanguage(e.target.value)}
                          title="The language this voice speaks"
                          className="bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-xs text-gray-300 outline-none focus:border-imagginary-500"
                        >
                          {CLONE_LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                        </select>
                        <button
                          onClick={handleClone}
                          disabled={!cloneName.trim() || isCloning || !cloneProvider}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-violet-700 hover:bg-violet-600 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          {isCloning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Mic className="w-3 h-3" />}
                          {isCloning ? 'Cloning…' : 'Clone Voice'}
                        </button>
                      </>
                    )}
                  </div>
                  <p className="text-[10px] text-gray-600">MP3, WAV, M4A or OGG · up to 10 MB · only clone a voice you have permission to use</p>
                  {cloneError && <p className="text-[10px] text-red-400">{cloneError}</p>}
                </div>
              )}

              {/* ── Lip sync ── */}
              <div className="rounded-lg border border-gray-800 bg-gray-900/30 p-4 space-y-2">
                <p className="text-xs font-semibold text-gray-400">Lip sync</p>
                {!panel.voicePath ? (
                  <p className="text-[10px] text-gray-600">Put a voice on this panel first. Then its character can speak the line.</p>
                ) : isGeneratingLipSync ? (
                  <>
                    <ProgressBar pct={lipSyncProgress.pct} label={lipSyncProgress.message} />
                    <button onClick={() => window.electronAPI?.cancelCloud()} className="text-[10px] text-gray-500 hover:text-gray-300 underline">Stop</button>
                  </>
                ) : (
                  <>
                    {panel.lipSyncPath && <p className="text-[10px] text-green-500">Lip sync ready. It is used in motion comics.</p>}
                    <button
                      onClick={handleGenerateLipSync}
                      disabled={!panel.generatedImageData || lipSyncTooLong}
                      className="w-full py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 text-xs rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {panel.lipSyncPath ? 'Make it again' : 'Make the character speak'}{lipSyncCost !== null && ` · ${lipSyncCost} credits`}
                    </button>
                    {lipSyncTooLong && <p className="text-[10px] text-amber-400">This line is longer than {lipSyncService.maxSeconds} seconds. Split it over two panels.</p>}
                    {lipSyncError && <p className="text-[10px] text-red-400">{lipSyncError}</p>}
                  </>
                )}
              </div>

            </div>
          )}
        </div>
      </div>
    </div>
  );
}
