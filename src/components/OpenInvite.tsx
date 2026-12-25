import React from 'react';
import { X } from 'lucide-react';
import { useEscape } from '../hooks/useEscape';

interface Props {
  title: string;
  onSave: () => void;
  onDiscard: () => void;
  onClose: () => void;
}

/** Joining a teammate's project closes the one that is open. */
export default function OpenInvite({ title, onSave, onDiscard, onClose }: Props) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-gray-950 border border-gray-800 rounded-xl shadow-2xl w-full max-w-md mx-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-800">
          <span className="text-sm font-semibold text-gray-100">Open the shared project?</span>
          <button onClick={onClose} title="Cancel" className="text-gray-500 hover:text-gray-300 transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="px-5 pt-4 text-xs text-gray-400 leading-relaxed">
          The shared project takes the place of “{title}”, which is open now.
        </p>
        <div className="flex justify-end gap-2 px-5 py-4">
          <button onClick={onDiscard} className="px-3 py-1.5 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors">
            Open without saving
          </button>
          <button onClick={onSave} className="px-3 py-1.5 rounded bg-violet-700 hover:bg-violet-600 text-white text-xs font-medium transition-colors">
            Save and open
          </button>
        </div>
      </div>
    </div>
  );
}

/** Joined, but the project is not here yet. It covers the app, because the project that is open now gets replaced. */
export function WaitingForTeam({ someoneHere, onCancel }: { someoneHere: boolean; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm">
      <div className="bg-gray-950 border border-gray-800 rounded-xl shadow-2xl w-full max-w-md mx-4 px-5 py-5">
        <p className="text-sm font-semibold text-gray-100">
          {someoneHere ? 'Loading the shared project…' : 'Waiting for a teammate'}
        </p>
        <p className="mt-2 text-xs text-gray-400 leading-relaxed">
          {someoneHere
            ? 'Your teammate is sending it.'
            : 'The project comes from a teammate who has it open. It appears here as soon as one of them is online.'}
        </p>
        <div className="flex justify-end mt-4">
          <button onClick={onCancel} className="px-3 py-1.5 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
