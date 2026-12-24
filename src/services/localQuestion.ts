/** Asks the user before a picture the cloud did not draw is drawn on their own computer instead. */
export interface LocalQuestion {
  reason: string;
  answer: (yes: boolean, remember: boolean) => void;
}

let show: ((question: LocalQuestion | null) => void) | null = null;
let last: Promise<unknown> = Promise.resolve();
/** Per reason: "no credits left: yes" must not also mean yes when the cloud refuses a picture for its content. */
const remembered = new Map<string, boolean>();

/** The window that shows the question. */
export function onLocalQuestion(listener: (question: LocalQuestion | null) => void): () => void {
  show = listener;
  return () => { if (show === listener) show = null; };
}

/** Two pictures can fail at the same time, so the questions wait for each other. */
export function askForLocal(reason: string): Promise<boolean> {
  const asked = last.then(() => {
    const known = remembered.get(reason);
    if (known !== undefined || !show) return known ?? false;
    return new Promise<boolean>((resolve) => {
      show?.({
        reason,
        answer: (yes, remember) => {
          if (remember) remembered.set(reason, yes);
          show?.(null);
          resolve(yes);
        },
      });
    });
  });
  last = asked;
  return asked;
}
