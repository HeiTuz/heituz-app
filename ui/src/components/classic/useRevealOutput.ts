import { useEffect, useRef } from "react";
import { useAppStore } from "../../store/useAppStore";
import { currentConfirm } from "../../lib/confirmQueue";
import { watchRunStart } from "../../lib/runStartWatch";

/** The create screen is a phone layout (the form is a sheet) at this width and below (hooks/useIsMobile). */
const PHONE_QUERY = "(max-width: 800px)";

/**
 * A running request must be shown where the person can see it. On a phone the form is a sheet over the result, so once the store first counts a new
 * request the caller puts the sheet away (`onStarted`) and the result stage takes the focus (without scrolling the page: the result is already the
 * screen). It fires once the store first counts a new request: a press that sends nothing (a refusal, a cancelled confirm, an empty prompt) never counts
 * anything, so it never closes the sheet or moves the focus. Requests that start through a template path are only counted after the server has
 * accepted them, so the wait is the same for those. Watching ends when `generate` settles, so a request that waits on the size-confirm dialog and
 * starts after that does not move anything.
 */
export function useRevealOutput() {
  const stageRef = useRef<HTMLDivElement>(null);
  // Every submit still waiting to start; a second press (the prompt's shortcut) must not drop the watch of the first.
  const watches = useRef(new Set<() => void>());
  useEffect(() => {
    const pending = watches.current;
    return () => { for (const stop of [...pending]) stop(); };
  }, []);

  const reveal = () => {
    if (typeof window.matchMedia !== "function" || !window.matchMedia(PHONE_QUERY).matches) return;
    // A dialog opened since the press (a style's details) keeps the focus; taking it would leave the dialog's trap behind.
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    stageRef.current?.focus({ preventScroll: true });
  };

  /** Watches the store from the press until the request is counted, then calls `onStarted` and focuses the stage once. Returns the function that stops watching (called when `generate` settles). */
  const revealWhenStarted = (onStarted: () => void): (() => void) => {
    const stopWatching = watchRunStart(useAppStore, () => {
      stop();
      onStarted();
      // After the results view renders and the sheet has gone.
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(reveal);
      else reveal();
    }, () => currentConfirm() !== null);
    const stop = () => {
      stopWatching();
      watches.current.delete(stop);
    };
    watches.current.add(stop);
    return stop;
  };

  return { stageRef, revealWhenStarted };
}
