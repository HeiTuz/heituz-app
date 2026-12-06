import { useEffect, useRef } from "react";

export type HistoryShortcut = "undo" | "redo";

export interface ShortcutEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

/** Inputs that take typed text keep the browser's own undo; range, checkbox and buttons do not. */
const NON_TEXT_INPUTS = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "file", "color", "image"]);

export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === "TEXTAREA") return true;
  return target.tagName === "INPUT" && !NON_TEXT_INPUTS.has((target as HTMLInputElement).type);
}

/** Cmd/Ctrl+Z is undo, with Shift redo. Typed text keeps its own undo; nothing here looks at the panel, the caller decides whether it is open. */
export function historyShortcut(event: ShortcutEventLike): HistoryShortcut | null {
  if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (isTextEntryTarget(event.target)) return null;
  return event.shiftKey ? "redo" : "undo";
}

interface Handlers {
  undo: () => void;
  redo: () => void;
}

/**
 * While the panel is open, Cmd/Ctrl+Z belongs to the recipe history and to nothing else: the key is taken in the capture phase
 * before the canvas shortcuts see it, and with no step to take it does nothing at all (it does not fall through to the
 * annotation undo behind the panel). The panel stops key events itself, so this has to sit on the window.
 */
export function useRetouchHistoryShortcuts(open: boolean, handlers: Handlers): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = historyShortcut(event);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current[action]();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);
}
