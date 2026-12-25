/** Picks one pose from the library and redraws the panel's character, or its two characters, in it. */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  X,
  Search,
  Play,
  Pause,
  Loader2,
  Lock,
  Film,
  Sparkles,
  AlertCircle,
  ArrowLeftRight,
} from 'lucide-react';

import { Panel } from '../types';
import {
  POSE_VOCABULARY,
  PoseTemplate,
  PoseKeyframe,
  PoseCategory,
  searchPoses,
  poseFigures,
  describePose,
  hasRoles,
  SKELETON_CONNECTIONS,
} from '../data/PoseVocabulary';
import { buildKeyframeSequence, expandSequence, matchPoseTemplates, poseBoxRatio } from '../services/PoseEngineService';
import { licenseService, creditCost } from '../services/LicenseService';
import { useEscape } from '../hooks/useEscape';

// ── Props ────────────────────────────────────────────────────────────────────

interface PoseEditorProps {
  panel: Panel;
  isPro: boolean;
  isGenerating: boolean;
  onGenerate: (params: {
    poseTemplateIds: string[];
    description: string;
    swapped?: boolean;
  }) => Promise<void>;
  /** The local pose model is missing: offer the download. */
  needsModel?: boolean;
  onModelInstalled?: () => void;
  onUpgrade?: () => void;
  onClose: () => void;
}

// ── Constants ────────────────────────────────────────────────────────────────

const CATEGORIES: { id: PoseCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'standing', label: 'Standing' },
  { id: 'sitting', label: 'Sitting' },
  { id: 'action', label: 'Action' },
  { id: 'combat', label: 'Combat' },
  { id: 'expressive', label: 'Expressive' },
  { id: 'ground', label: 'Ground' },
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'duo', label: 'Two people' },
];


// ── Stick Figure SVG Renderer ─────────────────────────────────────────────────

interface StickFigureProps {
  /** One person, or two from left to right. */
  figures: PoseKeyframe[];
  height?: number;
  dim?: boolean;
  highlight?: boolean;
}

function StickFigure({ figures, height = 108, dim = false, highlight = false }: StickFigureProps) {
  const width = height * poseBoxRatio(figures.length);
  const opacity = dim ? 0.35 : 1;
  // The second person has another colour, so that two people who touch stay easy to tell apart.
  const colors = highlight
    ? [{ line: '#c4b5fd', dot: '#ddd6fe' }, { line: '#5eead4', dot: '#99f6e4' }]
    : [{ line: '#7c3aed', dot: '#a78bfa' }, { line: '#0d9488', dot: '#2dd4bf' }];

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      style={{ opacity }}
      aria-hidden
    >
      {figures.map(({ joints }, person) => (
        <g key={person}>
          {SKELETON_CONNECTIONS.map(([a, b]) => {
            const ja = joints[a];
            const jb = joints[b];
            if (!ja || !jb) return null;
            return (
              <line
                key={`${a}-${b}`}
                x1={(ja.x * width).toFixed(1)}
                y1={(ja.y * height).toFixed(1)}
                x2={(jb.x * width).toFixed(1)}
                y2={(jb.y * height).toFixed(1)}
                stroke={colors[person].line}
                strokeWidth={highlight ? 2.5 : 2}
                strokeLinecap="round"
              />
            );
          })}
          {joints.map((j, i) => {
            if (!j) return null;
            return (
              <circle
                key={i}
                cx={(j.x * width).toFixed(1)}
                cy={(j.y * height).toFixed(1)}
                r={i < 5 ? 3.5 : 2.5}
                fill={colors[person].dot}
              />
            );
          })}
        </g>
      ))}
    </svg>
  );
}

// ── Pose Card ────────────────────────────────────────────────────────────────

interface PoseCardProps {
  template: PoseTemplate;
  selected: boolean;
  onClick: () => void;
}

function PoseCard({ template, selected, onClick }: PoseCardProps) {
  return (
    <button
      onClick={onClick}
      title={describePose(template)}
      className={`${template.partner ? 'col-span-2 ' : ''}relative flex flex-col items-center gap-1 p-2 rounded-lg border transition-all text-left ${
        selected
          ? 'border-violet-500 bg-violet-900/30 shadow-md shadow-violet-900/40'
          : 'border-gray-700 bg-gray-900 hover:border-gray-500 hover:bg-gray-800'
      }`}
    >
      <div className="h-[108px] flex items-center justify-center">
        <StickFigure figures={poseFigures(template)} highlight={selected} />
      </div>
      <span className="text-[10px] text-center text-gray-300 leading-tight line-clamp-2 w-full">
        {template.name}
      </span>
      {selected && (
        <div className="absolute top-1 right-1 w-3 h-3 rounded-full bg-violet-500 flex items-center justify-center">
          <span className="text-[7px] font-bold text-white">✓</span>
        </div>
      )}
    </button>
  );
}

// ── Animated Sequence Preview ─────────────────────────────────────────────────

interface SequencePreviewProps {
  frames: PoseKeyframe[];
  fps?: number;
}

function SequencePreview({ frames, fps = 8 }: SequencePreviewProps) {
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    setFrameIdx(0);
    setPlaying(false);
  }, [frames]);

  useEffect(() => {
    if (playing && frames.length > 1) {
      timerRef.current = setInterval(() => {
        setFrameIdx((idx) => (idx + 1) % frames.length);
      }, 1000 / fps);
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [playing, frames, fps]);

  if (frames.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-40 text-gray-600 gap-2">
        <Film className="w-8 h-8" />
        <span className="text-xs">Add poses to preview</span>
      </div>
    );
  }

  const current = frames[frameIdx];

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="bg-gray-900 border border-gray-700 rounded-lg p-3">
        <StickFigure figures={[current]} height={135} highlight />
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={() => setPlaying((v) => !v)}
          className="flex items-center gap-1 px-3 py-1.5 rounded bg-violet-700 hover:bg-violet-600 text-white text-xs font-medium transition-colors"
        >
          {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          {playing ? 'Pause' : 'Play'}
        </button>
        <span className="text-[10px] text-gray-500">
          {frameIdx + 1}/{frames.length}
        </span>
      </div>
      {/* Scrubber */}
      <input
        type="range"
        min={0}
        max={frames.length - 1}
        value={frameIdx}
        onChange={(e) => { setPlaying(false); setFrameIdx(Number(e.target.value)); }}
        className="w-full h-1 accent-violet-500"
      />
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────

export default function PoseEditor({
  panel,
  isPro,
  isGenerating,
  onGenerate,
  needsModel = false,
  onModelInstalled,
  onUpgrade,
  onClose,
}: PoseEditorProps) {
  useEscape(onClose);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PoseCategory | 'all'>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [swapped, setSwapped] = useState(false);
  const [description, setDescription] = useState('');
  const [autoMatchDone, setAutoMatchDone] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadMb, setDownloadMb] = useState('0');
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Derive filtered library
  const filteredPoses = React.useMemo(() => {
    let list = search.trim()
      ? searchPoses(search, POSE_VOCABULARY.length)
      : POSE_VOCABULARY;
    if (categoryFilter !== 'all') {
      list = list.filter((p) => p.category === categoryFilter);
    }
    return list;
  }, [search, categoryFilter]);

  // Auto-match on mount if panel has a motion description
  useEffect(() => {
    if (autoMatchDone) return;
    setAutoMatchDone(true);
    const seed = panel.motionDescription || panel.shotDescription;
    if (seed) {
      const matches = matchPoseTemplates(seed, 1, panel.characters.length);
      if (matches.length > 0) {
        setSelectedIds(matches.map((m) => m.id));
        setDescription(seed);
      }
    }
  }, []);

  // Dense frames for preview
  const previewFrames = React.useMemo(() => {
    if (selectedIds.length === 0) return [];
    const kfs = buildKeyframeSequence(selectedIds);
    return expandSequence(kfs, 8);
  }, [selectedIds]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  const togglePose = useCallback((id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? [] : [id]));
    setSwapped(false);
  }, []);

  const handleAutoMatch = () => {
    if (!description.trim()) return;
    const matches = matchPoseTemplates(description, 1, panel.characters.length);
    setSelectedIds(matches.map((m) => m.id));
    setSwapped(false);
  };

  const handleGenerate = () => {
    if (selectedIds.length > 0) onGenerate({ poseTemplateIds: selectedIds, description, swapped });
  };

  const handleDownloadControlnet = async () => {
    setIsDownloading(true);
    setDownloadError(null);
    setDownloadProgress(0);

    const cleanup = window.electronAPI?.onControlnetDownloadProgress?.(
      (data) => {
        setDownloadProgress(data.pct);
        setDownloadMb(data.mb);
      }
    );

    try {
      const result = await window.electronAPI?.downloadControlnetOpenpose?.();
      if (result?.success) {
        onModelInstalled?.();
        await onGenerate({ poseTemplateIds: selectedIds, description, swapped });
      } else {
        setDownloadError(result?.error ?? 'Download failed. Please try again.');
      }
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      cleanup?.();
      setIsDownloading(false);
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────────

  const selectedTemplates = selectedIds
    .map((id) => POSE_VOCABULARY.find((p) => p.id === id))
    .filter((t): t is PoseTemplate => !!t);

  const canGenerate = selectedIds.length > 0 && !isGenerating;
  const pair = selectedTemplates[0]?.partner ? selectedTemplates[0] : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[90vh] bg-gray-950 border border-gray-800 rounded-2xl flex flex-col overflow-hidden shadow-2xl">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-7 h-7 rounded-lg bg-violet-900/60 border border-violet-700/50 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-violet-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-gray-100">Pose Engine</h2>
              <p className="text-[10px] text-gray-500">
                Pick a pose and redraw the panel in it. With two people in the shot, use a pose from “Two people”.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-500 hover:text-gray-300 hover:bg-gray-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">

          {/* ── Left: Pose Library ──────────────────────────────────────────── */}
          <div className="w-[55%] flex flex-col border-r border-gray-800 min-h-0">

            {/* Search + category */}
            <div className="px-4 pt-4 pb-2 space-y-2 shrink-0">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search poses…"
                  className="w-full bg-gray-900 border border-gray-700 focus:border-violet-500 rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-200 placeholder-gray-600 outline-none transition-colors"
                />
              </div>
              <div className="flex gap-1 flex-wrap">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => setCategoryFilter(cat.id as PoseCategory | 'all')}
                    className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                      categoryFilter === cat.id
                        ? 'bg-violet-700 text-white'
                        : 'bg-gray-800 text-gray-400 hover:bg-gray-700 hover:text-gray-200'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Grid */}
            <div className="flex-1 overflow-y-auto px-4 pb-4">
              <div className="grid grid-cols-4 gap-2">
                {filteredPoses.map((template) => (
                  <PoseCard
                    key={template.id}
                    template={template}
                    selected={selectedIds.includes(template.id)}
                    onClick={() => togglePose(template.id)}
                  />
                ))}
                {filteredPoses.length === 0 && (
                  <div className="col-span-4 py-12 text-center text-gray-600 text-xs">
                    No poses match "{search}"
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* ── Right: Sequence + Controls ──────────────────────────────────── */}
          <div className="flex-1 flex flex-col min-h-0 p-4 gap-4">

            {/* Description + auto-match */}
            <div className="shrink-0 space-y-2">
              <label className="text-[10px] text-gray-500 uppercase tracking-wider">
                Describe the action
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAutoMatch()}
                  placeholder="e.g. the woman on the left falls to her knees"
                  className="flex-1 bg-gray-900 border border-gray-700 focus:border-violet-500 rounded-lg px-3 py-1.5 text-xs text-gray-200 placeholder-gray-600 outline-none transition-colors"
                />
                <button
                  onClick={handleAutoMatch}
                  className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 text-xs transition-colors whitespace-nowrap"
                  title="Auto-match poses from description"
                >
                  Auto-match
                </button>
              </div>
            </div>

            <p className="shrink-0 text-xs text-gray-400">
              {selectedTemplates[0]
                ? <><span className="text-gray-200 font-medium">{selectedTemplates[0].name}</span> — {describePose(selectedTemplates[0], swapped)}</>
                : 'Pick a pose in the library, or describe the action and let the app find one.'}
            </p>

            {/* Animated preview */}
            <div className="flex-1 flex flex-col items-center justify-center min-h-0">
              {pair ? (
                <div className="flex flex-col items-center gap-3">
                  <div className="bg-gray-900 border border-gray-700 rounded-lg p-3">
                    <StickFigure figures={poseFigures(pair, swapped)} height={180} highlight />
                  </div>
                  {hasRoles(pair) && (
                    <button
                      onClick={() => setSwapped((v) => !v)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-gray-800 hover:bg-gray-700 text-gray-200 text-xs font-medium transition-colors"
                    >
                      <ArrowLeftRight className="w-3 h-3" />
                      Swap roles
                    </button>
                  )}
                  <p className="text-xs text-gray-500 text-center max-w-xs">
                    Both people must already be in the panel. They stay on their side.
                    {!licenseService.hasCredits(creditCost('pose')) && ' Without credits your own computer draws this, and it often mixes up faces and clothes.'}
                  </p>
                </div>
              ) : (
                <SequencePreview frames={previewFrames} fps={8} />
              )}
            </div>

            {/* Pro gate / ControlNet download / Generate button */}
            {!isPro ? (
              <div className="shrink-0 bg-gray-900 border border-gray-700 rounded-xl p-4 text-center space-y-2">
                <div className="flex items-center justify-center gap-1.5 text-violet-400">
                  <Lock className="w-4 h-4" />
                  <span className="text-sm font-semibold">Pro Feature</span>
                </div>
                <p className="text-xs text-gray-500 leading-relaxed">
                  The pose engine redraws your character in the pose you pick.
                  Upgrade to Pro to use it.
                </p>
                <button onClick={onUpgrade} className="w-full px-4 py-2 bg-imagginary-500 hover:bg-imagginary-400 text-black text-sm font-semibold rounded-lg transition-colors">
                  Upgrade to Pro — $19/month
                </button>
              </div>
            ) : needsModel ? (
              <div className="shrink-0 bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
                <p className="text-xs font-semibold text-gray-200">OpenPose ControlNet required</p>
                <p className="text-xs text-gray-500 leading-relaxed">
                  Pose Engine needs the OpenPose ControlNet model (~1.4 GB).
                  Downloads once and is stored locally for all future sessions.
                </p>
                {downloadError && (
                  <p className="text-xs text-red-400 flex items-center gap-1.5">
                    <AlertCircle className="w-3 h-3 shrink-0" />
                    {downloadError}
                  </p>
                )}
                {isDownloading ? (
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-[10px] text-gray-500 font-mono">
                      <span>Downloading… {downloadMb} MB</span>
                      <span>{downloadProgress}%</span>
                    </div>
                    <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-violet-500 rounded-full transition-all duration-300"
                        style={{ width: `${downloadProgress}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={handleDownloadControlnet}
                    className="w-full px-4 py-2 bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold rounded-lg transition-colors"
                  >
                    Download OpenPose Model (~1.4 GB)
                  </button>
                )}
              </div>
            ) : (
              <button
                onClick={handleGenerate}
                disabled={!canGenerate}
                className={`shrink-0 flex items-center justify-center gap-2 w-full py-2.5 rounded-xl text-sm font-semibold transition-colors ${
                  canGenerate
                    ? 'bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-900/40'
                    : 'bg-gray-800 text-gray-600 cursor-not-allowed'
                }`}
              >
                {isGenerating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Generating…
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    {selectedIds.length === 0 ? 'Pick a pose' : `Redraw in this pose · ${creditCost('pose')} credits`}
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
