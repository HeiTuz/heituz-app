import { useCallback, useEffect, type KeyboardEvent } from "react";
import { deleteIntent, type DeleteIntent } from "./deleteKeys";
import { moveOfKey, type StripMove } from "./filmstrip";

/** Fields and players that use the arrow keys themselves; the viewer leaves those keys alone while one of them has the focus. */
function keepsArrowKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT", "VIDEO", "AUDIO"].includes(target.tagName);
}

/**
 * ArrowLeft/ArrowRight and Home/End page through the list, and Esc goes back to the grid, while the focus is in the stage or
 * the strip (the returned handler), and also while nothing has the focus at all (a window listener), as a photo editor does the
 * moment its library opens. Delete and Backspace move the viewed result to the trash (Shift: delete it for good, after a question) and
 * never act inside a text field. An open dialog or menu holds the focus itself, so Esc stays theirs without the viewer looking for them.
 */
export function useViewerKeys(active: boolean, onMove: (move: StripMove) => void, onExit: () => void, onDelete?: (intent: DeleteIntent) => void): (event: KeyboardEvent) => void {
  const onKeyDown = useCallback((event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || keepsArrowKeys(event.target)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onExit();
      return;
    }
    const intent = deleteIntent(event);
    if (intent && onDelete) {
      event.preventDefault();
      onDelete(intent);
      return;
    }
    const move = moveOfKey(event.key);
    if (!move) return;
    event.preventDefault();
    onMove(move);
  }, [onMove, onExit, onDelete]);
  useEffect(() => {
    if (!active) return;
    const onWindowKey = (event: globalThis.KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (document.activeElement && document.activeElement !== document.body) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onExit();
        return;
      }
      const intent = deleteIntent(event);
      if (intent && onDelete) {
        event.preventDefault();
        onDelete(intent);
        return;
      }
      const move = moveOfKey(event.key);
      if (!move) return;
      event.preventDefault();
      onMove(move);
    };
    window.addEventListener("keydown", onWindowKey);
    return () => window.removeEventListener("keydown", onWindowKey);
  }, [active, onMove, onExit, onDelete]);
  return onKeyDown;
}
