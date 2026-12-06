/**
 * How a thumbnail of the library's grid is opened, kept apart from React so it can be tested with injected timers.
 *
 * A mouse selects on a click and opens the viewer on a double click; Enter opens it from the keyboard. A finger opens it with
 * one tap (a double tap would fight the browser's zoom) and selects with a long press instead. The phone layout counts every
 * click as a tap. A press that moves is a scroll, and a long press does not turn into a tap when the finger lifts.
 */

/** How long a finger must stay down to select. Under the ~500ms where phones raise their own image menu. */
export const HOLD_MS = 450;
/** How far (px) a finger may drift during the hold before the press counts as a scroll. */
export const MOVE_SLOP = 10;

export interface GesturePointer {
  readonly pointerType: string;
  readonly clientX: number;
  readonly clientY: number;
}

export interface GestureTimers {
  set(run: () => void, ms: number): number;
  clear(id: number): void;
}

export interface TileGestureOptions {
  readonly onSelect: () => void;
  readonly onOpen: () => void;
  /** True while the phone layout is up: a click there is a tap and opens at once. */
  readonly openOnClick: () => boolean;
  readonly timers?: GestureTimers;
}

const browserTimers: GestureTimers = {
  set: (run, ms) => window.setTimeout(run, ms),
  clear: (id) => window.clearTimeout(id),
};

export function createTileGesture({ onSelect, onOpen, openOnClick, timers = browserTimers }: TileGestureOptions) {
  let finger = false;
  let held = false;
  let timer: number | null = null;
  let origin: { x: number; y: number } | null = null;

  const stopTimer = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  const tapOpens = () => finger || openOnClick();

  return {
    pointerDown(event: GesturePointer) {
      stopTimer();
      held = false;
      finger = event.pointerType === "touch";
      if (!finger) return;
      origin = { x: event.clientX, y: event.clientY };
      timer = timers.set(() => { timer = null; held = true; onSelect(); }, HOLD_MS);
    },
    pointerMove(event: GesturePointer) {
      if (timer === null || !origin) return;
      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > MOVE_SLOP) stopTimer();
    },
    /** The finger lifted: a hold that has not run yet is a tap. A hold that has run keeps `held` to swallow the click. */
    pointerUp: stopTimer,
    /** The browser took the touch (a scroll): nothing is selected or opened. */
    pointerCancel() {
      stopTimer();
      held = false;
    },
    /** `fromKeyboard`: Space on the element clicks it with no pointer, so an earlier touch says nothing about it. */
    click(fromKeyboard = false) {
      if (fromKeyboard) { finger = false; held = false; }
      if (held) { held = false; return; }
      if (tapOpens()) onOpen(); else onSelect();
    },
    doubleClick() {
      if (!tapOpens()) onOpen();
    },
    /** Enter opens; the return value says the caller should stop the key's own click. */
    key(key: string): boolean {
      if (key !== "Enter") return false;
      finger = false;
      onOpen();
      return true;
    },
    touching: () => finger,
    dispose: stopTimer,
  };
}

export type TileGesture = ReturnType<typeof createTileGesture>;
