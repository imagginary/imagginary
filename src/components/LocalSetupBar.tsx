import React from 'react';
import { AlertCircle, HardDriveDownload, Loader2, X } from 'lucide-react';
import type { LocalDrawing } from '../services/localDrawing';
import type { LocalSetupState } from '../types/electron';

interface Props {
  drawing: LocalDrawing;
  setup: LocalSetupState;
  onHide?: () => void;
}

const BUTTON = 'text-xs px-3 py-1 rounded shrink-0 transition-colors';

/** What is happening with drawing on this computer, why, and the one thing the user can do about it. */
export default function LocalSetupBar({ drawing, setup, onHide }: Props) {
  const { title, text, busy, action, canStop } = drawing;
  const Icon = busy ? Loader2 : action === 'Set up' ? HardDriveDownload : AlertCircle;
  return (
    <div role="status" className="flex items-start gap-3 px-3 py-2.5 bg-gray-900 border border-gray-700 rounded-lg text-left">
      <Icon className={`w-4 h-4 mt-0.5 shrink-0 text-imagginary-400 ${busy ? 'animate-spin' : ''}`} />
      <div className="flex-1 min-w-0">
        <p className="text-xs font-medium text-gray-200">{title}</p>
        <p className="text-[11px] text-gray-400 leading-relaxed">{text}</p>
        {canStop && (
          <>
            <p className="text-[11px] text-gray-500 mt-1 truncate">
              {[setup.step > 0 && `Part ${setup.step} of 3`, setup.message].filter(Boolean).join(': ')}
            </p>
            <div className="mt-1.5 h-1 bg-gray-800 rounded-full overflow-hidden">
              <div
                className={`h-full bg-imagginary-500 rounded-full transition-all ${setup.percent === null ? 'w-1/4 animate-pulse' : ''}`}
                style={setup.percent === null ? undefined : { width: `${setup.percent}%` }}
              />
            </div>
          </>
        )}
      </div>
      {action && (
        <button onClick={() => window.electronAPI?.startLocalSetup()} className={`${BUTTON} bg-imagginary-600 hover:bg-imagginary-500 text-black font-semibold`}>
          {action}
        </button>
      )}
      {canStop && (
        <button onClick={() => window.electronAPI?.stopLocalSetup()} className={`${BUTTON} text-gray-400 hover:text-gray-200 hover:bg-gray-800`} title="What is there already is kept">
          Stop
        </button>
      )}
      {onHide && (
        <button onClick={onHide} className="p-1 text-gray-500 hover:text-gray-300 shrink-0" title="Hide" aria-label="Hide">
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}
