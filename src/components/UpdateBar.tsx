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
    <div role="status" className="flex items-center gap-3 mx-3 mt-2 px-3 py-2 shrink-0 bg-gray-900 border border-imagginary-600/60 rounded-lg">
      <ArrowUpCircle className="w-4 h-4 shrink-0 text-imagginary-400" />
      <p className="flex-1 min-w-0 text-xs text-gray-200">
        Update ready: version {version}.
        <span className="text-gray-400"> Restart to install it, or it installs by itself when you quit.</span>
      </p>
      <button
        onClick={restart}
        disabled={restarting}
        className="text-xs px-3 py-1 rounded shrink-0 bg-imagginary-600 hover:bg-imagginary-500 disabled:opacity-50 text-black font-semibold transition-colors"
      >
        {restarting ? 'Restarting…' : 'Restart'}
      </button>
      <button onClick={() => setVersion(null)} className="p-1 text-gray-500 hover:text-gray-300 shrink-0" title="Later" aria-label="Later">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
