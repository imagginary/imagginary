import React, { useEffect, useState } from 'react';
import { ArrowUpCircle, X } from 'lucide-react';

/** Says that a new version is ready. `beforeRestart` saves the project; when it returns false, nothing happens. */
export default function UpdateBar({ beforeRestart }: { beforeRestart: () => Promise<boolean> }) {
  const [version, setVersion] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    window.electronAPI?.getReadyUpdate().then((ready) => ready && setVersion(ready)).catch(() => {});
    return window.electronAPI?.onUpdateReady(setVersion);
  }, []);

  if (!version) return null;

  async function restart() {
    setRestarting(true);
    if (!(await beforeRestart()) || !(await window.electronAPI?.installUpdate())) setRestarting(false);
  }

  return (
    <div role="status" className="flex items-center gap-3 px-4 py-2.5 shrink-0 bg-imagginary-500 text-black">
      <ArrowUpCircle className="w-5 h-5 shrink-0" />
      <p className="flex-1 min-w-0 text-sm">
        <strong className="font-semibold">Update ready: version {version}.</strong> Restart to install it, or it installs by itself when you quit.
      </p>
      <button
        onClick={restart}
        disabled={restarting}
        className="text-sm px-4 py-1.5 rounded shrink-0 bg-gray-950 hover:bg-gray-800 disabled:opacity-60 text-white font-semibold transition-colors"
      >
        {restarting ? 'Restarting…' : 'Restart now'}
      </button>
      <button onClick={() => setVersion(null)} className="p-1 text-black/60 hover:text-black shrink-0" title="Later" aria-label="Later">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
