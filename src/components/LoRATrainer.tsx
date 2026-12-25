import React, { useState, useRef, useEffect, useCallback } from 'react';
import { X, Upload, Check } from 'lucide-react';
import { StyleProfile } from '../types';
import { customStyleService } from '../services/CustomStyleService';
import { licenseService, creditCost } from '../services/LicenseService';
import { useCredits } from '../hooks/useCredits';

interface LoRATrainerProps {
  onClose: () => void;
  onStyleCreated: (style: StyleProfile) => void;
  onUse: (style: StyleProfile) => void;
}

type Step = 'upload' | 'configure' | 'training' | 'complete';

interface SelectedImage {
  path: string;
  previewUrl: string;
  name: string;
  size: number;
}

const QUALITY_CHECK_ITEMS = [
  { id: 'resolution', label: 'Images are high resolution (min 512×512px)' },
  { id: 'consistent', label: 'Images share a consistent style, character, or aesthetic' },
  { id: 'lighting',   label: 'Lighting and composition are clean — no blur or heavy grain' },
  { id: 'notext',     label: 'No watermarks, logos, or overlaid text' },
  { id: 'variety',    label: 'Images show variety (different angles, contexts) not copies' },
] as const;

const TRAINING_COST = creditCost('lora');

export default function LoRATrainer(props: LoRATrainerProps) {
  if (licenseService.isStudio()) return <Trainer {...props} />;
  return (
    <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center">
      <div className="bg-gray-950 border border-gray-800 rounded-xl p-6 max-w-sm w-full text-center">
        <p className="text-white font-medium mb-2">Studio feature</p>
        <p className="text-gray-400 text-sm mb-4">Training your own style requires a Studio subscription.</p>
        <button onClick={props.onClose} className="text-sm text-gray-400 hover:text-white transition-colors">Close</button>
      </div>
    </div>
  );
}

function Trainer({ onClose, onStyleCreated, onUse }: LoRATrainerProps) {
  const [trained, setTrained] = useState<StyleProfile | null>(null);
  const [step, setStep] = useState<Step>('upload');

  // Upload step state
  const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([]);
  const [qualityChecks, setQualityChecks] = useState<Record<string, boolean>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { loraRunsUsed: runsUsed, loraRunsLimit: runLimit } = useCredits();
  const runsLeft = Math.max(0, runLimit - runsUsed);

  // Configure step state
  const [styleName, setStyleName] = useState('');
  const [triggerWordBase, setTriggerWordBase] = useState('');
  const [promptSuffix, setPromptSuffix] = useState('');
  const [loraStrength, setLoraStrength] = useState(1.0);

  // A fixed random suffix is generated once when the component mounts and reused throughout.
  // This ensures the preview shown to the user matches what's actually sent to training.
  const triggerSuffix = useRef(Math.random().toString(36).substring(2, 6).toUpperCase());
  const triggerWord = triggerWordBase ? `${triggerWordBase}_${triggerSuffix.current}` : '';

  const trainingInFlight = useRef(false);
  const selectedImagesRef = useRef(selectedImages);
  useEffect(() => { selectedImagesRef.current = selectedImages; }, [selectedImages]);
  useEffect(() => {
    return () => {
      selectedImagesRef.current.forEach(img => URL.revokeObjectURL(img.previewUrl));
    };
  }, []);

  // Training step state
  const [trainingMessage, setTrainingMessage] = useState('');
  const [trainingProgress, setTrainingProgress] = useState(0);
  const [trainingError, setTrainingError] = useState<string | null>(null);

  useEffect(() => window.electronAPI?.onCloudProgress?.((data) => {
    if (data.handler !== 'start-style-training') return;
    setTrainingMessage(data.msg);
    setTrainingProgress(data.pct);
  }), []);

  function addFiles(files: FileList | null) {
    if (!files) return;
    const valid = Array.from(files).filter(
      (f) => f.type === 'image/jpeg' || f.type === 'image/png'
    );
    setSelectedImages((prev) => {
      const remaining = 20 - prev.length;
      const toAdd = valid.slice(0, remaining).map((f) => ({
        path: window.electronAPI?.getPathForFile(f) ?? '',
        previewUrl: URL.createObjectURL(f),
        name: f.name,
        size: f.size,
      }));
      return [...prev, ...toAdd];
    });
  }

  // Simple look-alike heuristic: coefficient of variation of file sizes < 3%
  const hasTooManyLookAlike = selectedImages.length >= 5 && (() => {
    const sizes = selectedImages.map(img => img.size);
    const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    if (mean === 0) return false;
    const stddev = Math.sqrt(sizes.map(s => (s - mean) ** 2).reduce((a, b) => a + b, 0) / sizes.length);
    return (stddev / mean) < 0.03;
  })();

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    addFiles(e.target.files);
    e.target.value = '';
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    addFiles(e.dataTransfer.files);
  }

  function removeImage(index: number) {
    setSelectedImages((prev) => {
      const next = [...prev];
      URL.revokeObjectURL(next[index].previewUrl);
      next.splice(index, 1);
      return next;
    });
  }

  const handleStartTraining = useCallback(async () => {
    if (trainingInFlight.current) return;
    trainingInFlight.current = true;
    setStep('training');
    setTrainingError(null);
    setTrainingProgress(0);

    try {
      setTrainingMessage('Uploading your images…');
      const started = await window.electronAPI!.startStyleTraining({
        imagePaths: selectedImages.map((img) => img.path),
        triggerWord,
      });
      if (!started.success || !started.generationId) throw new Error(started.error ?? 'The training could not start');

      // Saved right away, so the training is not lost if the app closes.
      const pending: StyleProfile = {
        id: `custom-${Date.now()}`,
        name: styleName.trim(),
        description: `Custom trained style · ${selectedImages.length} reference images`,
        loraName: `${triggerWord.toLowerCase()}_lora`,
        loraStrength,
        triggerWord,
        promptSuffix: [triggerWord, promptSuffix.trim()].filter(Boolean).join(', '),
        negativePrompt: '',
        tier: 'studio',
        previewImageUrl: null,
        isCustom: true,
        trainingStatus: 'training',
        trainingJobId: started.generationId,
        trainedAt: Date.now(),
        trainingImageCount: selectedImages.length,
      };
      await customStyleService.saveCustomStyle(pending);

      setTrainingMessage('Training — this usually takes 10 to 20 minutes…');
      const finished = customStyleService.watchTraining(pending, (minutes) => {
        if (minutes > 0) setTrainingMessage(`Training — ${minutes} min so far…`);
        setTrainingProgress(Math.min(95, 12 + minutes * 5));
      });
      onStyleCreated(pending);
      setTrained(await finished);
      setTrainingProgress(100);
      setStep('complete');
    } catch (err) {
      setTrainingError(err instanceof Error ? err.message : 'Unknown error');
      setTrainingMessage('Training failed');
    } finally {
      trainingInFlight.current = false;
    }
  }, [selectedImages, styleName, triggerWord, promptSuffix, loraStrength, onStyleCreated]);

  const totalCredits = licenseService.getRemainingCredits();
  const canAfford = licenseService.hasCredits(TRAINING_COST);

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <div
      className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-gray-950 border border-gray-800 rounded-xl w-full max-w-2xl mx-4 flex flex-col max-h-[90vh]">

        {/* ── Header ── */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-800 shrink-0">
          {step === 'upload' && (
            <div>
              <h2 className="text-white font-semibold text-base">Train Brand Style</h2>
              <p className="text-gray-500 text-xs mt-0.5">Upload 10–20 reference images that represent your visual style</p>
              <p className="text-violet-400/70 text-xs mt-1">{runsUsed} of {runLimit} trainings used this month</p>
            </div>
          )}
          {step === 'configure' && (
            <div>
              <h2 className="text-white font-semibold text-base">Configure Style</h2>
              <p className="text-gray-500 text-xs mt-0.5">{selectedImages.length} images selected</p>
            </div>
          )}
          {step === 'training' && (
            <h2 className="text-white font-semibold text-base">Training…</h2>
          )}
          {step === 'complete' && (
            <h2 className="text-white font-semibold text-base">Style ready</h2>
          )}
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-300 transition-colors p-1"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* ── Upload step ── */}
        {step === 'upload' && (
          <>
            <div className="p-6 flex-1 overflow-y-auto min-h-0">
              {/* Drop zone */}
              <div
                onDrop={handleDrop}
                onDragOver={(e) => e.preventDefault()}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-gray-700 hover:border-violet-500 rounded-xl p-8 text-center cursor-pointer transition-colors mb-4"
              >
                <Upload className="w-8 h-8 text-gray-500 mx-auto mb-3" />
                <p className="text-gray-300 text-sm font-medium">Drop images here or click to browse</p>
                <p className="text-gray-500 text-xs mt-1">
                  JPG, PNG — 10 minimum, 20 maximum · Best results with consistent style
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png"
                  multiple
                  className="hidden"
                  onChange={handleFileSelect}
                />
              </div>

              {/* Preview grid */}
              {selectedImages.length > 0 && (
                <div className="grid grid-cols-5 gap-2 mb-4">
                  {selectedImages.map((img, i) => (
                    <div key={i} className="relative aspect-square rounded-lg overflow-hidden group">
                      <img src={img.previewUrl} alt="" className="w-full h-full object-cover" />
                      <button
                        onClick={(e) => { e.stopPropagation(); removeImage(i); }}
                        className="absolute top-1 right-1 bg-black/60 rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        <X className="w-2.5 h-2.5 text-white" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Validation warning */}
              {selectedImages.length > 0 && selectedImages.length < 10 && (
                <p className="text-amber-400 text-xs mb-4">
                  Add at least {10 - selectedImages.length} more image{10 - selectedImages.length !== 1 ? 's' : ''} for best results
                </p>
              )}

              {/* Look-alike warning */}
              {hasTooManyLookAlike && (
                <p className="text-amber-400 text-xs mb-4">
                  ⚠ Your images look very similar — add variety for better style generalization
                </p>
              )}

              {/* Quality checklist */}
              {selectedImages.length > 0 && (
                <div className="bg-gray-900 border border-gray-700 rounded-lg p-4 mt-4">
                  <p className="text-xs font-semibold text-gray-300 mb-3">
                    ✦ Before you continue — checklist for best results:
                  </p>
                  <div className="space-y-2">
                    {QUALITY_CHECK_ITEMS.map(item => (
                      <label key={item.id} className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={qualityChecks[item.id] || false}
                          onChange={e => setQualityChecks(prev => ({ ...prev, [item.id]: e.target.checked }))}
                          className="mt-0.5 accent-violet-500"
                        />
                        <span className="text-xs text-gray-400">{item.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-gray-800 flex items-center justify-between shrink-0">
              <div>
                <p className="text-xs text-gray-500">{TRAINING_COST} credits · 10 to 20 minutes</p>
                <p className="text-xs text-gray-600 mt-0.5">{runsUsed} of {runLimit} trainings used this month</p>
              </div>
              <button
                onClick={() => setStep('configure')}
                disabled={selectedImages.length < 10 || Object.values(qualityChecks).filter(Boolean).length < QUALITY_CHECK_ITEMS.length}
                className="px-4 py-2 bg-violet-600 hover:bg-violet-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors"
              >
                Continue →
              </button>
            </div>
          </>
        )}

        {/* ── Configure step ── */}
        {step === 'configure' && (
          <>
            <div className="p-6 flex-1 overflow-y-auto min-h-0 space-y-5">
              {/* Style name */}
              <div>
                <label className="text-xs font-medium text-gray-300 block mb-1.5">Style name</label>
                <input
                  value={styleName}
                  onChange={(e) => setStyleName(e.target.value)}
                  placeholder="e.g. Dark Nordic Crime, Pastel Anime, Corporate Realism"
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-violet-500 focus:outline-none transition-colors"
                />
              </div>

              {/* Trigger word */}
              <div>
                <label className="text-xs font-medium text-gray-300 block mb-1.5">
                  Trigger word
                  <span className="text-gray-500 font-normal ml-1">— a base word that activates your style</span>
                </label>
                <input
                  value={triggerWordBase}
                  onChange={(e) => setTriggerWordBase(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))}
                  placeholder="e.g. MYNORDIC, MYBRAND, MYANIME"
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-violet-500 focus:outline-none font-mono transition-colors"
                />
                {triggerWordBase ? (
                  <p className="text-xs text-gray-500 mt-1">
                    Final trigger word:{' '}
                    <span className="font-mono text-violet-400">{triggerWord}</span>
                    {' '}— a unique suffix is added automatically to prevent accidental activation in unrelated prompts.
                  </p>
                ) : (
                  <p className="text-xs text-gray-600 mt-1">A unique suffix will be appended automatically to avoid collisions with common words.</p>
                )}
              </div>

              {/* Prompt suffix */}
              <div>
                <label className="text-xs font-medium text-gray-300 block mb-1.5">
                  Prompt suffix
                  <span className="text-gray-500 font-normal ml-1">— appended to every generated panel</span>
                </label>
                <input
                  value={promptSuffix}
                  onChange={(e) => setPromptSuffix(e.target.value)}
                  placeholder="e.g. dark moody cinematography, nordic crime aesthetic"
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-violet-500 focus:outline-none transition-colors"
                />
              </div>

              {/* LoRA strength */}
              <div>
                <label className="text-xs font-medium text-gray-300 block mb-1.5">
                  Style strength: {loraStrength.toFixed(1)}
                </label>
                <input
                  type="range"
                  min="0.5"
                  max="1.5"
                  step="0.1"
                  value={loraStrength}
                  onChange={(e) => setLoraStrength(parseFloat(e.target.value))}
                  className="w-full accent-violet-500"
                />
                <div className="flex justify-between text-xs text-gray-600 mt-1">
                  <span>Subtle (0.5)</span>
                  <span>Balanced (1.0)</span>
                  <span>Strong (1.5)</span>
                </div>
              </div>

              {/* Credit warning */}
              {!canAfford && (
                <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3">
                  <p className="text-red-400 text-xs">
                    Insufficient credits. Training costs {TRAINING_COST} credits — you have {totalCredits}.
                  </p>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-gray-800 flex items-center justify-between shrink-0">
              <div>
                <button onClick={() => setStep('upload')} className="text-sm text-gray-400 hover:text-white transition-colors">
                  ← Back
                </button>
                {runsLeft === 0 && (
                  <p className="text-amber-400 text-xs mt-1">
                    You've used all {runLimit} trainings for this month. New ones come with your next monthly credits.
                  </p>
                )}
              </div>
              <button
                onClick={handleStartTraining}
                disabled={!styleName.trim() || !triggerWordBase.trim() || !canAfford || runsLeft === 0}
                className="px-4 py-2 bg-violet-600 hover:bg-violet-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors"
              >
                Start Training — {TRAINING_COST} credits
              </button>
            </div>
          </>
        )}

        {/* ── Training step ── */}
        {step === 'training' && (
          <div className="p-6 flex-1 flex flex-col items-center justify-center text-center min-h-0">
            {!trainingError ? (
              <>
                <div className="w-16 h-16 rounded-full border-4 border-violet-500 border-t-transparent animate-spin mb-6" />
                <h3 className="text-white font-medium mb-2 text-sm">{trainingMessage}</h3>
                <div className="w-full max-w-xs bg-gray-800 rounded-full h-1.5 mb-3">
                  <div
                    className="bg-violet-500 h-1.5 rounded-full transition-all duration-1000"
                    style={{ width: `${trainingProgress}%` }}
                  />
                </div>
                <p className="text-gray-600 text-xs max-w-xs">
                  You can close this window — training continues in the background.
                  Your style will appear in the Style Vault when ready.
                </p>
              </>
            ) : (
              <>
                <div className="text-red-400 text-4xl mb-4 font-light">✕</div>
                <h3 className="text-white font-medium mb-2">Training failed</h3>
                <p className="text-red-400 text-sm mb-6 max-w-xs">{trainingError}</p>
                <button
                  onClick={() => { setTrainingError(null); setStep('configure'); }}
                  className="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-white text-sm rounded-lg transition-colors"
                >
                  Try again
                </button>
              </>
            )}
          </div>
        )}

        {/* ── Complete step ── */}
        {step === 'complete' && (
          <div className="p-6 flex-1 flex flex-col items-center justify-center text-center min-h-0">
            <div className="w-16 h-16 rounded-full bg-violet-500/20 flex items-center justify-center mb-6">
              <Check className="w-8 h-8 text-violet-400" />
            </div>
            <h3 className="text-white font-semibold text-lg mb-2">"{styleName}" is ready</h3>
            <p className="text-gray-400 text-sm mb-6 max-w-xs">
              Your brand style has been trained and added to your Style Vault.
              You can switch styles at any time.
            </p>
            <button
              onClick={() => { if (trained) onUse(trained); onClose(); }}
              className="px-6 py-2 bg-violet-600 hover:bg-violet-500 text-white text-sm font-medium rounded-lg transition-colors"
            >
              Start using my style
            </button>
          </div>
        )}

      </div>
    </div>
  );
}
