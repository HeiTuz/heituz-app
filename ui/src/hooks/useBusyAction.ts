import { useCallback, useEffect, useRef, useState } from "react";

/** Runs `action` once at a time: `busy` is true until its promise settles, so a second click cannot queue a second question. */
export function useBusyAction(action: () => Promise<unknown> | void): [busy: boolean, run: () => void] {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const run = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const settle = () => {
      running.current = false;
      if (alive.current) setBusy(false);
    };
    void Promise.resolve(action()).then(settle, settle);
  }, [action]);
  return [busy, run];
}
