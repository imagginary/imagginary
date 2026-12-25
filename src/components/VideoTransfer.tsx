/** Animates a panel from a short video: either copies the movement exactly, or describes it to a motion engine. */

import React, { useState } from 'react';
import { X, Upload, Film, Loader2, AlertCircle } from 'lucide-react';
import { Panel } from '../types';
import { videoTransferService, transferCost, MAX_DURATION_S } from '../services/VideoTransferService';
import { comfyUIService } from '../services/ComfyUIService';
import { CloudFeatureError, isCanceled } from '../services/CloudService';
import { FEATURES } from '../../supabase/functions/_shared/pricing';
import MotionEnginePicker, { motionEngineNote, useMotionEngine } from './MotionEnginePicker';
import { ProFeatureGate } from './ProFeatureGate';
import { useEscape } from '../hooks/useEscape';

// ── Types ─────────────────────────────────────────────────────────────────────

interface VideoTransferProps {
  panel: Panel;
  isPro: boolean;
  onComplete: (videoData: string) => void;
  onClose: () => void;
  onUpgrade?: () => void;
  onOpenSettings?: () => void;
}

// ── Main component ────────────────────────────────────────────────────────────

export default function VideoTransfer({
  panel,
  isPro,
  onComplete,
  onClose,
  onUpgrade,
  onOpenSettings,
}: VideoTransferProps) {
  useEscape(onClose);
  const [dragOver, setDragOver] = useState(false);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [validating, setValidating] = useState(false);
  const [userPrompt, setUserPrompt] = useState('');
  const [mode, setMode] = useState<'copy' | 'describe'>('copy');
  const [engine, setEngine] = useMotionEngine();
  const [isGenerating, setIsGenerating] = useState(false);
  const [analysisStep, setAnalysisStep] = useState('');
  const [error, setError] = useState<string | null>(null);

  // ── Pro gate (defense-in-depth — toolbar button already blocks Community users) ──
  if (!isPro) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
        <div className="bg-gray-950 border border-gray-800 rounded-xl max-w-sm w-full mx-4">
          <ProFeatureGate
            feature="Video Transfer"
            description="Film a movement on your phone and your panel's character repeats it."
            highlight={`Up to ${MAX_DURATION_S} seconds · ${FEATURES.motion_transfer.credits} credits per second`}
            onUpgrade={() => { onUpgrade?.(); onClose(); }}
            tierRequired="pro"
          />
          <button
            onClick={onClose}
            className="text-xs text-gray-600 hover:text-gray-400 transition-colors w-full text-center pb-5"
          >
            Maybe later
          </button>
        </div>
      </div>
    );
  }

  // ── File handling ─────────────────────────────────────────────────────────────

  async function handleSelectVideo(filePath: string, displayName: string) {
    setError(null);
    setSelectedFilePath(filePath);
    setFileName(displayName);
    setVideoDuration(null);
    setValidating(true);
    try {
      const result = await videoTransferService.validateVideo(filePath);
      setVideoDuration(result.duration);
      if (!result.valid) setError(result.rejectionReason ?? 'This video cannot be used');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read video metadata');
    } finally {
      setValidating(false);
    }
  }

  async function handleBrowseFile() {
    const result = await window.electronAPI!.showOpenDialog({
      title: 'Select Reference Video',
      filters: [{ name: 'Video', extensions: ['mp4', 'mov'] }],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths?.length > 0) {
      const filePath = result.filePaths[0];
      const displayName = filePath.split('/').pop() ?? filePath.split('\\').pop() ?? filePath;
      await handleSelectVideo(filePath, displayName);
    }
  }

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (!file || isGenerating) return;
    const filePath = window.electronAPI?.getPathForFile(file);
    if (filePath) await handleSelectVideo(filePath, file.name);
  }

  /** Closing while a job runs stops it. */
  function handleClose() {
    if (isGenerating) window.electronAPI?.cancelCloud();
    onClose();
  }

  // ── Generate ──────────────────────────────────────────────────────────────────

  const canGenerate =
    !!selectedFilePath &&
    !!panel.generatedImageData &&
    !validating &&
    !isGenerating &&
    (videoDuration ?? 0) > 0 &&
    (videoDuration ?? 0) <= MAX_DURATION_S;

  async function handleGenerate() {
    if (!selectedFilePath || !canGenerate) return;
    setIsGenerating(true);
    setError(null);

    const onProgress = (_pct: number, msg: string) => setAnalysisStep(msg);
    const imageData = panel.generatedImageData ?? '';
    try {
      if (mode === 'copy') {
        setAnalysisStep('Uploading your video…');
        onComplete(await videoTransferService.transfer(imageData, selectedFilePath, userPrompt.trim(), onProgress));
        return;
      }
      setAnalysisStep('Watching the movement…');
      const analysis = await window.electronAPI!.analyzeVideoMotion({ videoPath: selectedFilePath });
      if (!analysis.success) throw new CloudFeatureError(analysis.error ?? 'The movement could not be described', analysis.code ?? 'internal');
      const prompt = [analysis.motionDescription, userPrompt.trim()].filter(Boolean).join('. ');
      onComplete(await comfyUIService.animatePanelCloud(imageData, prompt, engine, onProgress));
    } catch (err) {
      if (!isCanceled(err)) setError(err instanceof Error ? err.message : 'Video transfer failed');
    } finally {
      setIsGenerating(false);
      setAnalysisStep('');
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-gray-950 border border-gray-800 rounded-2xl shadow-2xl flex flex-col w-full max-w-lg mx-4 max-h-[90vh] overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <Film className="w-4 h-4 text-violet-400" />
            <span className="text-sm font-semibold text-gray-100">Video Transfer</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-imagginary-900/60 text-imagginary-400 border border-imagginary-700/40 uppercase tracking-wide">Pro+</span>
          </div>
          <button
            onClick={handleClose}
            title={isGenerating ? 'Stop and close' : 'Close'}
            className="p-1.5 rounded text-gray-500 hover:text-gray-300 hover:bg-gray-800 transition-colors disabled:opacity-30"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6">
          <p className="text-gray-400 text-xs mb-4">
            Pick a short video of someone moving. Your panel's character repeats the movement.
          </p>

          {error && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 mb-4 bg-red-950/50 border border-red-700/50 rounded-lg text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Drop zone */}
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            onClick={isGenerating ? undefined : handleBrowseFile}
            className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
              dragOver
                ? 'border-violet-500 bg-violet-950/20'
                : 'border-gray-700 hover:border-blue-500'
            }`}
          >
            {validating ? (
              <>
                <Loader2 size={24} className="text-violet-400 mx-auto mb-2 animate-spin" />
                <p className="text-gray-300 text-sm">Reading video…</p>
              </>
            ) : (
              <>
                <Upload size={24} className="text-gray-500 mx-auto mb-2" />
                <p className="text-gray-300 text-sm">Drop video here or click to browse</p>
                <p className="text-gray-500 text-xs mt-1">MP4, MOV · up to {MAX_DURATION_S} seconds · one person, whole body in view</p>
              </>
            )}
          </div>

          {/* Selected file info */}
          {selectedFilePath && (
            <div className="mt-3 flex items-center gap-2 text-xs text-gray-400">
              <Film size={12} />
              <span>{fileName}</span>
              {videoDuration !== null && (
                <>
                  <span className="text-gray-600">·</span>
                  <span>{videoDuration.toFixed(1)}s</span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Prompt */}
        {selectedFilePath && (
          <div className="px-6 pb-4">
            <label className="text-xs font-medium text-gray-300 block mb-1.5">
              Anything to add? <span className="text-gray-500 font-normal">(optional)</span>
            </label>
            <textarea
              value={userPrompt}
              onChange={(e) => setUserPrompt(e.target.value)}
              disabled={isGenerating}
              placeholder="e.g. detective turns to face camera, dramatic reveal, zoom in on face"
              className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-blue-500 focus:outline-none resize-none disabled:opacity-50"
              rows={2}
            />
          </div>
        )}

        {/* Engine selector + Generate button */}
        {selectedFilePath && (
          <div className="px-6 pb-6">
            <div className="grid grid-cols-2 gap-2 mb-3">
              {([
                ['copy', 'Copy the movement', 'Follows the video step by step'],
                ['describe', 'Use it as a guide', 'Similar movement, freer camera'],
              ] as const).map(([id, title, hint]) => (
                <button
                  key={id}
                  onClick={() => setMode(id)}
                  disabled={isGenerating}
                  className={`px-3 py-2 text-left rounded-lg border transition-colors disabled:opacity-50 ${
                    mode === id ? 'border-violet-500 bg-violet-950/40 text-white' : 'border-gray-700 bg-gray-900 text-gray-400 hover:text-white'
                  }`}
                >
                  <div className="text-xs font-medium">{title}</div>
                  <div className="text-[10px] opacity-75">{hint}</div>
                </button>
              ))}
            </div>
            {mode === 'copy' && (
              <p className="text-xs text-gray-500 mb-3">Works best with one person in the panel: with several, all of them may copy the movement. The clip has no sound.</p>
            )}
            {mode === 'describe' && (
              <div className="mb-3">
                <MotionEnginePicker engine={engine} onChange={setEngine} disabled={isGenerating} onOpenSettings={onOpenSettings} />
              </div>
            )}

            <button
              onClick={handleGenerate}
              disabled={!canGenerate}
              className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg flex items-center justify-center gap-2"
            >
              {isGenerating && <Loader2 className="w-4 h-4 animate-spin" />}
              {isGenerating ? analysisStep || 'Working…' : 'Animate panel'}
            </button>

            <p className="text-xs text-gray-600 text-center mt-2">
              {mode === 'copy'
                ? `${transferCost(videoDuration ?? 0)} credits for ${(videoDuration ?? 0) < FEATURES.motion_transfer.minUnits ? `the minimum of ${FEATURES.motion_transfer.minUnits} s` : `${(videoDuration ?? 0).toFixed(1)} s`} · credits come back if it fails`
                : motionEngineNote(engine)}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
