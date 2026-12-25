import React, { useState, useEffect, useRef } from 'react';
import { RefreshCw, ChevronRight, ChevronLeft, Clapperboard, X } from 'lucide-react';
import { StyleProfile } from '../types';
import type { LocalDrawing } from '../services/localDrawing';
import type { LocalSetupState } from '../types/electron';
import LocalSetupBar from './LocalSetupBar';
import { telemetryService } from '../services/TelemetryService';
import { useEscape } from '../hooks/useEscape';
import {
  STYLE_CINEMATIC_FILM,
  STYLE_ANIMATION_KEYFRAME,
  STYLE_GRAPHIC_NOVEL,
  STYLE_GAME_PREVIS,
} from '../data/StyleVault';

type ProjectType = 'film' | 'animation' | 'graphic-novel' | 'game';

const PROJECT_TYPES: { type: ProjectType; emoji: string; label: string; subtitle: string }[] = [
  { type: 'film',          emoji: '🎬', label: 'Film / Short',    subtitle: 'Realistic frames in colour' },
  { type: 'animation',     emoji: '✏️',  label: 'Animation',       subtitle: 'Clean lines and clear poses' },
  { type: 'graphic-novel', emoji: '📖', label: 'Graphic Novel',   subtitle: 'Bold ink in black and white' },
  { type: 'game',          emoji: '🎮', label: 'Game / Previs',   subtitle: 'Concept art for cutscenes' },
];

// StyleVault is the single source of truth — no inline style data here.
const STYLE_BY_PROJECT_TYPE: Record<ProjectType, StyleProfile> = {
  'film':          STYLE_CINEMATIC_FILM,
  'animation':     STYLE_ANIMATION_KEYFRAME,
  'graphic-novel': STYLE_GRAPHIC_NOVEL,
  'game':          STYLE_GAME_PREVIS,
};

const EXAMPLE_SHOTS: Record<ProjectType, string> = {
  'film':          'A detective sits at a desk by a rain-streaked window, smoke curling under a single lamp. Neon light from the street. Low angle.',
  'animation':     'A young wizard raises her staff, wind whipping her cloak. Dramatic low angle. Magic hour lighting.',
  'graphic-novel': 'Extreme close-up on weathered eyes scanning a crowded marketplace. Ink sketch. High contrast shadows.',
  'game':          'A soldier emerges from fog into a ruined city. Wide establishing shot. Overcast light. Cinematic.',
};

export interface WelcomeCompleteParams {
  title: string;
  style: StyleProfile;
  firstShot: string;
}

interface Props {
  drawing: LocalDrawing;
  setup: LocalSetupState;
  onRefreshServices: () => void;
  onComplete: (params: WelcomeCompleteParams) => void;
  isDismissible?: boolean;
  onDismiss?: () => void;
  /** Pro and Studio work without the local engines. */
  isPro?: boolean;
  onActivateLicense?: () => void;
}

export default function WelcomeFlow({ drawing, setup, onRefreshServices, onComplete, isDismissible = false, onDismiss, isPro = false, onActivateLicense }: Props) {
  useEscape(() => { if (isDismissible) onDismiss?.(); });
  const [step, setStep] = useState(1);
  const [projectType, setProjectType] = useState<ProjectType | null>(null);
  const [projectTitle, setProjectTitle] = useState('Untitled Project');
  const [shotDescription, setShotDescription] = useState('');
  const [visible, setVisible] = useState(false);
  const [systemInfo, setSystemInfo] = useState<any>(null);
  const autoAdvancedRef = useRef(false);

  // Fade in on mount
  useEffect(() => { requestAnimationFrame(() => setVisible(true)); }, []);

  useEffect(() => {
    window.electronAPI?.getSystemMemory?.().then(setSystemInfo).catch((err) => {
      console.warn('[WelcomeFlow] Failed to get system memory:', err);
    });
  }, []);

  // Reset auto-advance flag on unmount so a remounted instance advances again if services reconnect
  useEffect(() => {
    return () => { autoAdvancedRef.current = false; };
  }, []);

  // Nothing to set up: go straight to the first question.
  const canDraw = isPro || drawing.ready;
  useEffect(() => {
    if (step !== 1 || !canDraw || autoAdvancedRef.current) return;
    const timer = setTimeout(() => { autoAdvancedRef.current = true; setStep(2); }, 800);
    return () => clearTimeout(timer);
  }, [step, canDraw]);

  function handleComplete() {
    if (!projectType || !shotDescription.trim()) return;
    if (!telemetryService.hasAnswered()) {
      // Show consent step before finishing
      setStep(4);
      return;
    }
    try { localStorage.setItem('imagginary_onboarded', '1'); } catch (err) { console.warn('[WelcomeFlow] Failed to persist welcome state:', err); }
    onComplete({
      title: projectTitle.trim() || 'Untitled Project',
      style: STYLE_BY_PROJECT_TYPE[projectType],
      firstShot: shotDescription.trim(),
    });
  }

  function handleConsentAndComplete(grant: boolean) {
    if (grant) telemetryService.grant();
    else telemetryService.deny();
    try { localStorage.setItem('imagginary_onboarded', '1'); } catch (err) { console.warn('[WelcomeFlow] Failed to persist welcome state:', err); }
    onComplete({
      title: projectTitle.trim() || 'Untitled Project',
      style: STYLE_BY_PROJECT_TYPE[projectType!],
      firstShot: shotDescription.trim(),
    });
  }

  // When project type selected, pre-fill the example shot if field is blank
  function selectProjectType(t: ProjectType) {
    setProjectType(t);
    if (!shotDescription) setShotDescription(EXAMPLE_SHOTS[t]);
  }

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-gray-950/95 transition-opacity duration-300 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {/* Card */}
      <div className="w-full max-w-lg bg-gray-900 border border-gray-800 rounded-xl shadow-2xl flex flex-col relative">
        {isDismissible && onDismiss && (
          <button
            onClick={onDismiss}
            className="absolute top-3 right-3 p-1.5 text-gray-600 hover:text-gray-300 transition-colors z-10"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        )}
        {/* Header */}
        <div className="flex flex-col items-center pt-8 pb-5 px-8 border-b border-gray-800">
          <div className="flex items-center gap-2 mb-1">
            {/* 32px mark — simplified for small sizes per brand guidelines */}
            <svg width="28" height="28" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
              <rect x="14" y="14" width="28" height="22" rx="2" fill="none" stroke="#ceaf82" strokeWidth="2" opacity="0.4"/>
              <rect x="6" y="6" width="28" height="22" rx="2" fill="#080808" stroke="#ceaf82" strokeWidth="2.5"/>
              <rect x="3" y="10" width="4" height="3" rx="0.75" fill="#ceaf82" opacity="0.7"/>
              <rect x="3" y="16" width="4" height="3" rx="0.75" fill="#ceaf82" opacity="0.7"/>
              <rect x="33" y="10" width="4" height="3" rx="0.75" fill="#ceaf82" opacity="0.7"/>
              <rect x="33" y="16" width="4" height="3" rx="0.75" fill="#ceaf82" opacity="0.7"/>
            </svg>
            <span className="text-imagginary-400 text-sm font-semibold tracking-widest uppercase">Imagginary</span>
          </div>
          <p className="text-gray-500 text-xs">AI Storyboard Generator</p>
          {/* Step dots */}
          <div className="flex items-center gap-2 mt-5">
            {[1, 2, 3, 4].map((s) => (
              <span
                key={s}
                className={`rounded-full transition-all duration-300 ${
                  s === step ? 'w-5 h-2 bg-imagginary-400' : s < step ? 'w-2 h-2 bg-imagginary-600' : 'w-2 h-2 bg-gray-700'
                }`}
              />
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="px-8 py-6 min-h-[300px] flex flex-col">

          {/* ── Step 1 ── */}
          {step === 1 && (
            <div className="flex flex-col gap-4 flex-1">
              <div>
                <h2 className="text-lg font-semibold text-gray-100">Welcome</h2>
                <p className="text-sm text-gray-500 mt-0.5">
                  Imagginary draws for free on this computer. With Pro or Studio it draws in the cloud, and nothing has to be set up.
                </p>
              </div>

              {!canDraw && <LocalSetupBar drawing={drawing} setup={setup} />}
              {!canDraw && setup.phase === 'off' && (
                <button
                  onClick={onRefreshServices}
                  className="self-start flex items-center gap-1.5 px-3 py-2 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Check again
                </button>
              )}
              <button
                onClick={() => setStep(2)}
                className="mt-auto ml-auto flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold bg-imagginary-500 hover:bg-imagginary-400 text-black transition-colors"
              >
                Continue
                <ChevronRight className="w-4 h-4" />
              </button>
              <div className="flex justify-center gap-4 text-xs text-gray-500">
                <button onClick={onActivateLicense} className="underline hover:text-gray-300">I have a Pro or Studio key</button>
                <button onClick={onDismiss} className="underline hover:text-gray-300">Skip the introduction</button>
              </div>
            </div>
          )}

          {/* ── Step 2 ── */}
          {step === 2 && (
            <div className="flex flex-col gap-4 flex-1">
              <div>
                <h2 className="text-lg font-semibold text-gray-100">What are you making?</h2>
                <p className="text-sm text-gray-500 mt-0.5">This sets the visual style. You can change it at any time.</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {PROJECT_TYPES.map(({ type, emoji, label, subtitle }) => (
                  <button
                    key={type}
                    onClick={() => selectProjectType(type)}
                    className={`flex flex-col items-start gap-0.5 px-3 py-3 rounded-lg border text-left transition-all ${
                      projectType === type
                        ? 'border-imagginary-500 bg-imagginary-500/10 text-gray-100'
                        : 'border-gray-700 bg-gray-800/50 text-gray-300 hover:border-gray-600 hover:bg-gray-800'
                    }`}
                  >
                    <span className="text-xl leading-none mb-1">{emoji}</span>
                    <span className="text-sm font-medium">{label}</span>
                    <span className="text-xs text-gray-500">{subtitle}</span>
                  </button>
                ))}
              </div>
              <div>
                <label className="text-xs text-gray-500 mb-1 block">Project name</label>
                <input
                  type="text"
                  value={projectTitle}
                  onChange={(e) => setProjectTitle(e.target.value)}
                  placeholder="Untitled Project"
                  className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-sm text-gray-100 placeholder-gray-600 outline-none focus:border-imagginary-500 transition-colors"
                />
              </div>
              <div className="flex items-center gap-3 mt-auto">
                <button
                  onClick={() => setStep(1)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Back
                </button>
                <button
                  onClick={() => setStep(3)}
                  disabled={!projectType}
                  className="ml-auto flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold bg-imagginary-500 hover:bg-imagginary-400 text-black transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  Continue
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* ── Step 3 ── */}
          {step === 3 && (
            <div className="flex flex-col gap-4 flex-1">
              <div>
                <h2 className="text-lg font-semibold text-gray-100">Your first panel</h2>
                <p className="text-sm text-gray-500 mt-0.5">Describe a shot. Be specific — angle, mood, lighting all help.</p>
              </div>
              <textarea
                value={shotDescription}
                onChange={(e) => setShotDescription(e.target.value)}
                placeholder={projectType ? EXAMPLE_SHOTS[projectType] : 'Describe your shot…'}
                rows={5}
                className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-3 text-sm text-gray-100 placeholder-gray-600 outline-none focus:border-imagginary-500 transition-colors resize-none"
              />
              {systemInfo?.speedCategory === 'slow' && (
                <div className="p-3 bg-amber-900/20 border border-amber-800/40 rounded-lg">
                  <p className="text-[11px] text-amber-400 font-medium mb-1">
                    ⚡ Panel generation may be slow on your machine
                  </p>
                  <p className="text-[10px] text-amber-600 leading-relaxed">
                    {systemInfo.isAppleSilicon
                      ? `Your Mac has ${Math.round(systemInfo.totalGB)}GB unified memory. Generation works best with 16GB+.`
                      : `Your machine has ${Math.round(systemInfo.totalGB)}GB RAM without a detected GPU. Each panel may take 3–8 minutes.`
                    }
                    {' '}Pro users generate panels in under 10 seconds via cloud — no GPU needed.
                  </p>
                </div>
              )}
              {!canDraw && <p className="text-xs text-gray-500">Your shot is saved now. It can be drawn as soon as this computer is ready.</p>}
              <div className="flex items-center gap-3 mt-auto">
                <button
                  onClick={() => setStep(2)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Back
                </button>
                <button
                  onClick={handleComplete}
                  disabled={!shotDescription.trim()}
                  className="ml-auto flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-imagginary-500 hover:bg-imagginary-400 text-black transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <Clapperboard className="w-4 h-4" />
                  {canDraw ? 'Generate My First Panel' : 'Create My First Panel'}
                </button>
              </div>
            </div>
          )}

          {/* ── Step 4 — Telemetry consent ── */}
          {step === 4 && (
            <div className="flex flex-col gap-5 flex-1">
              <div>
                <h2 className="text-lg font-semibold text-gray-100">Help us improve Imagginary</h2>
                <p className="text-sm text-gray-400 mt-2 leading-relaxed">
                  We'd like to collect anonymous usage data — which features you use, how often you generate panels.
                  No prompts, no images, no personal data. Ever.
                </p>
              </div>
              <div className="flex flex-col gap-2 mt-auto">
                <button
                  onClick={() => handleConsentAndComplete(true)}
                  className="w-full px-4 py-2.5 rounded-lg text-sm font-semibold bg-imagginary-500 hover:bg-imagginary-400 text-black transition-colors"
                >
                  Yes, share anonymously
                </button>
                <button
                  onClick={() => handleConsentAndComplete(false)}
                  className="w-full px-4 py-2.5 rounded-lg text-sm font-medium text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
                >
                  No thanks
                </button>
                <p className="text-xs text-gray-600 text-center mt-1">
                  You can change this anytime in settings. We use Umami — open source, GDPR compliant.
                </p>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
