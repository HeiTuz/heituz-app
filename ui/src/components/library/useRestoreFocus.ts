import { useEffect, useRef, type RefObject } from "react";

/** How many animation frames the restore keeps trying before it gives up and settles anyway. */
const RESTORE_FRAMES = 30;

/**
 * The viewer just gave way to the grid (`restore`): the thumbnail that was up takes the keyboard focus when it mounts, and says so
 * through `settle`. The grid is virtual, so the thumbnail may mount some moments after the grid does; the effect waits for that.
 * Focus only counts once it is still on the thumbnail a frame later: a grid that re-renders right after the viewer closes can
 * replace the element and drop the focus, so the restore tries again on the next frame instead of settling on a lost focus.
 */
export function useRestoreFocus<T extends HTMLElement>(restore: boolean, settle?: () => void): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (!restore) return;
    let frame = 0;
    let handle = 0;
    const attempt = () => {
      const element = ref.current;
      if (element && document.activeElement !== element) element.focus({ preventScroll: true });
      handle = requestAnimationFrame(() => {
        frame += 1;
        if ((ref.current && document.activeElement === ref.current) || frame >= RESTORE_FRAMES) settle?.();
        else attempt();
      });
    };
    attempt();
    return () => cancelAnimationFrame(handle);
  }, [restore, settle]);
  return ref;
}
