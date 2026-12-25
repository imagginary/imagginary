import React, { useEffect, useState } from 'react';
import { Monitor } from 'lucide-react';
import { outOfCredits, refusedForContent } from '../data/ContentRules';
import { LocalQuestion, onLocalQuestion } from '../services/localQuestion';

/** Shown when the cloud did not draw a picture and this computer could. */
export default function LocalQuestionDialog({ onOpenRules, onBuyCredits }: { onOpenRules: () => void; onBuyCredits: () => void }) {
  const [question, setQuestion] = useState<LocalQuestion | null>(null);
  const [remember, setRemember] = useState(false);
  useEffect(() => onLocalQuestion((next) => { setRemember(false); setQuestion(next); }), []);
  if (!question) return null;

  const button = 'text-xs px-3 py-1.5 rounded transition-colors';
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-6">
      <div
        role="alertdialog" aria-modal="true" aria-labelledby="local-question"
        onKeyDown={(e) => { if (e.key === 'Escape') question.answer(false, remember); }}
        className="w-full max-w-md bg-gray-900 border border-gray-700 rounded-xl p-5 shadow-2xl"
      >
        <h2 id="local-question" className="flex items-center gap-2 text-sm font-semibold text-gray-100">
          <Monitor className="w-4 h-4 text-imagginary-400" /> The cloud did not draw this picture
        </h2>
        <p className="mt-2 text-xs text-gray-300 leading-relaxed">{question.reason}</p>
        <p className="mt-2 text-xs text-gray-400 leading-relaxed">
          {refusedForContent(question.reason) ? (
            <>
              Was a normal scene blocked by mistake? Then this computer can draw it, without credits. It will look different
              from your other pictures, and the same rules apply:{' '}
              <button onClick={onOpenRules} className="text-imagginary-400 hover:text-imagginary-300 underline">What you can make</button>
            </>
          ) : 'This computer can draw it instead, without credits. It will look different from your other pictures.'}
        </p>
        <label className="mt-3 flex items-center gap-2 text-xs text-gray-400 cursor-pointer">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-imagginary-500" />
          Do the same for this problem until I close the app
        </label>
        <div className="mt-4 flex justify-end gap-2">
          {outOfCredits(question.reason) && (
            <button onClick={() => { question.answer(false, false); onBuyCredits(); }} className={`${button} mr-auto text-imagginary-400 hover:text-imagginary-300`}>
              Get more credits
            </button>
          )}
          <button onClick={() => question.answer(true, remember)} className={`${button} bg-gray-800 hover:bg-gray-700 text-gray-200`}>
            Draw on this computer
          </button>
          <button autoFocus onClick={() => question.answer(false, remember)} className={`${button} bg-imagginary-600 hover:bg-imagginary-500 text-black font-semibold`}>
            Don't draw it
          </button>
        </div>
      </div>
    </div>
  );
}
