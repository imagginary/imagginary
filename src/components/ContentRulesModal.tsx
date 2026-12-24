import React, { useEffect } from 'react';
import { AlertTriangle, Check, X } from 'lucide-react';
import { CONTENT_RULES } from '../data/ContentRules';

const LOOK = [
  { Icon: Check, color: 'text-emerald-400' },
  { Icon: AlertTriangle, color: 'text-amber-400' },
  { Icon: X, color: 'text-red-400' },
];

export default function ContentRulesModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    // First in line, so that Escape does not also answer a question behind this page.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-labelledby="content-rules"
        className="bg-gray-950 border border-gray-800 rounded-xl shadow-2xl w-full max-w-3xl mx-4 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-800">
          <h2 id="content-rules" className="text-sm font-semibold text-gray-100">What you can make</h2>
          <button autoFocus onClick={onClose} className="text-gray-500 hover:text-gray-300 transition-colors" title="Close" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-5 space-y-5 text-xs text-gray-400 leading-relaxed">
          <p>
            Crime, action, horror and war belong in film, and you can storyboard them here. What matters is how graphic
            a picture is. These rules apply to everything you make with Imagginary.
          </p>

          <div className="grid grid-cols-3 gap-4">
            {CONTENT_RULES.map(({ title, items }, i) => {
              const { Icon, color } = LOOK[i];
              return (
                <section key={title} className="border border-gray-800 rounded-lg p-3">
                  <h3 className={`flex items-center gap-1.5 font-semibold mb-2 ${color}`}><Icon className="w-3.5 h-3.5" /> {title}</h3>
                  <ul className="space-y-1.5 text-gray-300">{items.map((item) => <li key={item}>{item}</li>)}</ul>
                </section>
              );
            })}
          </div>

          <p>
            <span className="text-gray-200">A tip:</span> show the moment before or after. A raised knife, a shadow on the wall
            or a shocked face often says more than the injury itself.
          </p>
          <p>
            <span className="text-gray-200">If something is blocked,</span> your credits come back. Try a milder description.
            The services that draw for Pro and Studio check every picture, and sometimes they block a normal scene by mistake.
          </p>
          <p>
            <span className="text-gray-200">On your own computer</span> nothing is checked, so keeping to these rules is up to you.
          </p>
        </div>
      </div>
    </div>
  );
}
