import React, { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';

/** Shown to Pro and Studio until they confirm their age. The main process keeps the cloud closed until then. */
export default function AgeDialog() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    window.electronAPI?.isAdultConfirmed().then((confirmed) => setOpen(!confirmed)).catch(() => {});
  }, []);

  if (!open) return null;

  async function confirm() {
    const ok = await window.electronAPI?.confirmAdult().catch(() => false);
    setError(!ok);
    if (ok) setOpen(false);
  }

  const button = 'text-xs px-3 py-1.5 rounded transition-colors';
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-6">
      <div role="alertdialog" aria-modal="true" aria-labelledby="age-question" className="w-full max-w-md bg-gray-900 border border-gray-700 rounded-xl p-5 shadow-2xl">
        <h2 id="age-question" className="flex items-center gap-2 text-sm font-semibold text-gray-100">
          <ShieldCheck className="w-4 h-4 text-imagginary-400" /> Are you 18 or older?
        </h2>
        <p className="mt-2 text-xs text-gray-300 leading-relaxed">
          Pro and Studio use cloud services that are only for adults: 18 or older, or the adult age where you live if that is higher.
        </p>
        <p className="mt-2 text-xs text-gray-400 leading-relaxed">
          If you are younger, the cloud stays off. You can still draw on your own computer.
        </p>
        {error && <p className="mt-2 text-xs text-red-400">Your answer could not be saved. Please try again.</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={() => setOpen(false)} className={`${button} bg-gray-800 hover:bg-gray-700 text-gray-200`}>No, I'm younger</button>
          <button onClick={confirm} className={`${button} bg-imagginary-600 hover:bg-imagginary-500 text-black font-semibold`}>Yes, I'm an adult</button>
        </div>
      </div>
    </div>
  );
}
