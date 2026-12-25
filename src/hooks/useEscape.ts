import { useEffect, useRef } from 'react';

const open: { current: () => void }[] = [];

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && !e.defaultPrevented) open[open.length - 1]?.current();
}

/** Escape closes the window that was opened last, and only that one. */
export function useEscape(close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open.length) window.addEventListener('keydown', onKey);
    open.push(latest);
    return () => {
      open.splice(open.indexOf(latest), 1);
      if (!open.length) window.removeEventListener('keydown', onKey);
    };
  }, []);
}
