import React from 'react';

/** Before a new or another project takes the place of work that was never saved. */
export default function UnsavedDialog({ onAnswer }: { onAnswer: (answer: 'save' | 'discard' | 'cancel') => void }) {
  const button = 'text-xs px-3 py-1.5 rounded transition-colors';
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-6">
      <div
        role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title"
        onKeyDown={(e) => { if (e.key === 'Escape') onAnswer('cancel'); }}
        className="w-full max-w-md bg-gray-900 border border-gray-700 rounded-xl p-5 shadow-2xl"
      >
        <h2 id="unsaved-title" className="text-sm font-semibold text-gray-100">Save your project first?</h2>
        <p className="mt-2 text-xs text-gray-300 leading-relaxed">It was not saved yet. Without saving, its panels are gone.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={() => onAnswer('cancel')} className={`${button} text-gray-400 hover:text-gray-200`}>Cancel</button>
          <button onClick={() => onAnswer('discard')} className={`${button} bg-gray-800 hover:bg-gray-700 text-gray-200`}>Don't save</button>
          <button autoFocus onClick={() => onAnswer('save')} className={`${button} bg-imagginary-600 hover:bg-imagginary-500 text-black font-semibold`}>Save</button>
        </div>
      </div>
    </div>
  );
}
