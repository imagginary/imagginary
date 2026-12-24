import React, { useRef, useEffect, useState } from 'react';
import { Sparkles, Loader2, AlertCircle, WifiOff, ChevronDown, ChevronUp } from 'lucide-react';
import { FILM_DICTIONARY } from '../data/FilmLanguageDictionary';

// Options from FILM_DICTIONARY — single source of truth
const SHOT_TYPE_OPTIONS = FILM_DICTIONARY.filter((t) => t.category === 'shot-type').map((t) => t.term);
const ANGLE_OPTIONS     = FILM_DICTIONARY.filter((t) => t.category === 'camera-angle').map((t) => t.term);
const MOOD_OPTIONS      = FILM_DICTIONARY.filter((t) => t.category === 'mood').map((t) => t.term);

export interface ShotConstraints {
  shotType: string;
  angle: string;
  mood: string;
}

interface ShotInputProps {
  /** Pro and Studio read and draw shots in the cloud, so the local engines are optional. */
  isPro?: boolean;
  value: string;
  onChange: (value: string) => void;
  onGenerate: () => void;
  onOptionsChange: (opts: ShotConstraints) => void;
  isGenerating: boolean;
  disabled: boolean;
  estimatedSeconds?: number | null;
  onUpgradeClick?: () => void;
  onOpenRules?: () => void;
}

function ConstraintSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1 flex-1 min-w-0">
      <span className="text-[10px] text-gray-600 uppercase tracking-wider">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-xs text-gray-300 outline-none focus:border-imagginary-600 transition-colors"
      >
        <option value="">— any —</option>
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    </div>
  );
}

export default function ShotInput({
  value,
  onChange,
  onGenerate,
  onOptionsChange,
  isGenerating,
  disabled,
  estimatedSeconds,
  onUpgradeClick,
  onOpenRules,
  isPro = false,
}: ShotInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [shotType, setShotType] = useState('');
  const [angle, setAngle]       = useState('');
  const [mood, setMood]         = useState('');

  useEffect(() => {
    if (!isGenerating) inputRef.current?.focus();
  }, [isGenerating]);

  // Notify parent whenever any constraint changes
  function updateShotType(v: string) { setShotType(v); onOptionsChange({ shotType: v, angle, mood }); }
  function updateAngle(v: string)    { setAngle(v);    onOptionsChange({ shotType, angle: v, mood }); }
  function updateMood(v: string)     { setMood(v);     onOptionsChange({ shotType, angle, mood: v }); }

  const constraintsSet = shotType || angle || mood;

  // Generate also works while this computer is not ready: it keeps the shot and says why it waits.
  const canGenerate = !isGenerating && !disabled && value.trim().length > 0;

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && canGenerate) onGenerate();
  }

  return (
    <div className="px-6 py-4 border-t border-gray-800 bg-gray-950/80">
      <div className="flex gap-3">
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isGenerating}
          placeholder="Describe a shot... e.g. A detective stands in a rain-soaked alley at midnight, low angle, film noir"
          className="flex-1 bg-gray-900 border border-gray-700 focus:border-imagginary-600 rounded-lg px-4 py-3 text-sm text-gray-200 placeholder-gray-600 outline-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        />
        <button
          onClick={onGenerate}
          disabled={!canGenerate}
          className="flex items-center gap-2 px-5 py-3 bg-imagginary-600 hover:bg-imagginary-500 disabled:bg-gray-800 disabled:text-gray-600 text-black font-semibold text-sm rounded-lg transition-colors"
          title="Generate panel (Enter)"
        >
          {isGenerating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Generating</span>
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" />
              <span>Generate</span>
            </>
          )}
        </button>
      </div>

      <p className="mt-2 text-[10px] text-gray-700">
        Press Enter to generate · Describe shot type, subject, setting, mood, lighting
        {onOpenRules && <>{' · '}<button className="text-gray-500 hover:text-gray-300 underline" onClick={onOpenRules}>What you can make</button></>}
      </p>
      {estimatedSeconds && estimatedSeconds > 60 && (
        <p className="text-[9px] text-amber-700 mt-1">
          ⏱ Estimated {Math.round(estimatedSeconds / 60)}–{Math.round(estimatedSeconds / 60) + 3} min on your hardware
          {onUpgradeClick && (
            <>
              {' · '}
              <button className="underline" onClick={onUpgradeClick}>
                Pro generates in ~10s via cloud
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}
