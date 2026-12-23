import React, { useEffect, useState } from 'react';
import type { MotionEngine } from '../services/ComfyUIService';
import { creditCost } from '../services/LicenseService';

const STORAGE_KEY = 'motionEngine';

const ENGINES: { id: MotionEngine; name: string; hint: string; note: string }[] = [
  { id: 'standard', name: 'Standard', hint: `5 s + sound · ${creditCost('motion')} credits`, note: 'MiniMax H3 · 5 seconds with sound · usually under a minute' },
  { id: 'premium', name: 'Premium ✦', hint: `5 s + sound · ${creditCost('motion_premium')} credits`, note: 'Muse Video 2 · the best quality, 5 seconds with sound · usually a few minutes' },
  { id: 'veo', name: 'Veo 3.1', hint: 'your Fal.ai key', note: 'Veo 3.1 · billed to your own Fal.ai account, no Imagginary credits' },
];

export function motionEngineNote(engine: MotionEngine): string {
  const { note } = ENGINES.find((e) => e.id === engine)!;
  return engine === 'veo' ? note : `${note} · credits come back if it fails`;
}

/** The motion engine the user picked last, shared by every screen that makes clips. */
export function useMotionEngine(): [MotionEngine, (engine: MotionEngine) => void] {
  const [engine, setEngine] = useState<MotionEngine>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return ENGINES.some((e) => e.id === saved) ? (saved as MotionEngine) : 'standard';
  });
  return [engine, (next) => { localStorage.setItem(STORAGE_KEY, next); setEngine(next); }];
}

/** Whether the user saved their own Fal.ai key, which Veo needs. */
export function useVeoKey(): boolean {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    window.electronAPI?.checkVeoKey?.().then((r) => setConfigured(r.configured)).catch(() => {});
  }, []);
  return configured;
}

interface Props {
  engine: MotionEngine;
  onChange: (engine: MotionEngine) => void;
  disabled?: boolean;
  onOpenSettings?: () => void;
}

export default function MotionEnginePicker({ engine, onChange, disabled, onOpenSettings }: Props) {
  const veoReady = useVeoKey();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-xs text-gray-500">Engine:</span>
        <div className="flex rounded-lg overflow-hidden border border-gray-700">
          {ENGINES.map((e, i) => (
            <button
              key={e.id}
              onClick={() => onChange(e.id)}
              disabled={disabled}
              className={`px-3 py-1.5 text-xs transition-colors disabled:opacity-50 ${i ? 'border-l border-gray-700' : ''} ${
                engine === e.id ? 'bg-violet-600 text-white' : 'bg-gray-900 text-gray-400 hover:text-white'
              }`}
            >
              <div className="font-medium">{e.name}</div>
              <div className="text-[10px] opacity-75">{e.hint}</div>
            </button>
          ))}
        </div>
      </div>
      {engine === 'veo' && !veoReady && (
        <p className="text-xs text-amber-400">
          ⚠ Veo needs your own Fal.ai key.{' '}
          <button onClick={onOpenSettings} className="text-violet-400 underline">Add it in Settings →</button>
        </p>
      )}
    </div>
  );
}
