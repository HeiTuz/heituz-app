/**
 * The "show the original" control as a pure state machine, so a press and a click can be told apart with timestamps the caller
 * hands in (event.timeStamp) and nothing here reads a clock.
 *
 * - A short press and release of the button (pointer, Space or Enter) pins the original on or off: the button is a toggle.
 * - A long press shows the original while it is held and goes back when released.
 * - A click that no press led to (an assistive technology activates the button with a click alone) pins the original on or off too.
 * - The backslash key only holds: the original shows while it is down. It never pins.
 * - Losing focus or the pointer ends a hold and leaves the pin alone; closing the panel clears everything.
 */

/** A press shorter than this is a click that pins; this long or longer is a hold. */
export const COMPARE_HOLD_MS = 300;

export type CompareSource = "pointer" | "key" | "backslash";

export interface CompareState {
  /** The original stays on after a click. */
  readonly pinned: boolean;
  /** When the button press that has not been released began. */
  readonly pressedAt: number | null;
  /** The backslash key is down. */
  readonly keyHeld: boolean;
}

export type CompareEvent =
  | { type: "press"; source: CompareSource; at: number }
  | { type: "release"; source: CompareSource; at: number }
  | { type: "activate" }
  | { type: "cancel" }
  | { type: "close" };

export const INITIAL_COMPARE: CompareState = { pinned: false, pressedAt: null, keyHeld: false };

export function compareReducer(state: CompareState, event: CompareEvent): CompareState {
  switch (event.type) {
    case "press":
      if (event.source === "backslash") return state.keyHeld ? state : { ...state, keyHeld: true };
      // A second press before the release (key repeat, a second finger) changes nothing: the first one still decides.
      return state.pressedAt === null ? { ...state, pressedAt: event.at } : state;
    case "release": {
      if (event.source === "backslash") return state.keyHeld ? { ...state, keyHeld: false } : state;
      if (state.pressedAt === null) return state;
      const click = event.at - state.pressedAt < COMPARE_HOLD_MS;
      return { ...state, pressedAt: null, pinned: click ? !state.pinned : state.pinned };
    }
    case "activate":
      return { ...state, pinned: !state.pinned };
    case "cancel":
      return state.pressedAt === null && !state.keyHeld ? state : { ...state, pressedAt: null, keyHeld: false };
    case "close":
      return state === INITIAL_COMPARE ? state : INITIAL_COMPARE;
  }
}

/**
 * The click that a pointer or key press already answered (a mouse up, or Space on a button, ends in a click right after the release,
 * in the same input event): it is left alone, so one press is one toggle. A click with no such release before it is an activation.
 */
export const CLICK_AFTER_RELEASE_MS = 200;
export const isAnsweredClick = (releasedAt: number | null, clickedAt: number): boolean =>
  releasedAt !== null && clickedAt - releasedAt >= 0 && clickedAt - releasedAt < CLICK_AFTER_RELEASE_MS;

/** True while the preview should show the original photo. */
export function showsOriginal(state: CompareState): boolean {
  return state.pinned || state.pressedAt !== null || state.keyHeld;
}
