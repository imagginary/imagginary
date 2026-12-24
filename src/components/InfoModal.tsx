import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface Props {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
}

/** A page to read, on top of everything else. */
export default function InfoModal({ title, onClose, wide = false, children }: Props) {
  useEffect(() => {
    // First in line, so that Escape does not also answer a question behind this page.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-label={title}
        className={`bg-gray-950 border border-gray-800 rounded-xl shadow-2xl w-full ${wide ? 'max-w-3xl' : 'max-w-xl'} mx-4 max-h-[90vh] overflow-y-auto`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-800">
          <h2 className="text-sm font-semibold text-gray-100">{title}</h2>
          <button autoFocus onClick={onClose} className="text-gray-500 hover:text-gray-300 transition-colors" title="Close" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-5 py-5 space-y-5 text-xs text-gray-400 leading-relaxed">{children}</div>
      </div>
    </div>
  );
}
