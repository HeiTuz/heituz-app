import { useCallback, useEffect, useReducer } from "react";
import { compareReducer, INITIAL_COMPARE, showsOriginal, type CompareSource } from "./retouchCompare";

/** The backslash key works anywhere except inside a text field (a range slider is not one). */
function editable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "range"));
}

/**
 * Compare with the original: hold the button or the backslash key to look, click the button to keep the original on.
 * The state machine is in retouchCompare.ts; this wires it to the window and closes it with the panel.
 */
export function useRetouchCompare(open: boolean) {
  const [state, dispatch] = useReducer(compareReducer, INITIAL_COMPARE);
  const press = useCallback((source: CompareSource, at: number) => dispatch({ type: "press", source, at }), []);
  const release = useCallback((source: CompareSource, at: number) => dispatch({ type: "release", source, at }), []);
  const activate = useCallback(() => dispatch({ type: "activate" }), []);
  const cancel = useCallback(() => dispatch({ type: "cancel" }), []);
  useEffect(() => {
    if (!open) {
      dispatch({ type: "close" });
      return undefined;
    }
    const down = (event: KeyboardEvent) => {
      if (event.key === "\\" && !editable(event.target)) press("backslash", event.timeStamp);
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === "\\") release("backslash", event.timeStamp);
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", cancel);
    };
  }, [open, press, release, cancel]);
  return { showOriginal: showsOriginal(state), originalPinned: state.pinned, pressOriginal: press, releaseOriginal: release, activateOriginal: activate, cancelOriginal: cancel };
}
