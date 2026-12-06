import type { KeyboardEvent } from "react";

export function nodeRunChord(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): "missing-only" | "regenerate-all" | "select-all" | null {
  if (!(event.metaKey || event.ctrlKey) || event.shiftKey) return null;
  if (event.key === "Enter") return event.altKey ? "regenerate-all" : "missing-only";
  return !event.altKey && event.key.toLowerCase() === "a" ? "select-all" : null;
}

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && target.matches("input, textarea, select, [contenteditable=true]");
}

export function isCanvasBackground(target: EventTarget | null, wrapper: HTMLElement | null): boolean {
  return target === wrapper
    || target instanceof HTMLElement && target.classList.contains("react-flow__pane");
}

export function shouldOpenNodePalette(
  event: KeyboardEvent<HTMLElement>,
  wrapper: HTMLElement | null,
  graphEmpty: boolean,
): boolean {
  if (isEditable(event.target) || !isCanvasBackground(event.target, wrapper)) return false;
  return event.key === "/" || event.key === " " && graphEmpty;
}

/**
 * Graph undo/redo chord detection (030): mod+z / mod+shift+z on the canvas,
 * never inside editable targets (prompt textareas keep native undo).
 */
export function graphHistoryChord(
  event: KeyboardEvent<HTMLElement>,
): "undo" | "redo" | null {
  if (isEditable(event.target)) return null;
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.key !== "z" && event.key !== "Z") return null;
  return event.shiftKey ? "redo" : "undo";
}

export function paletteAnchor(wrapper: HTMLElement | null): { clientX: number; clientY: number } {
  const rect = wrapper?.getBoundingClientRect();
  return rect
    ? { clientX: rect.left + rect.width / 2, clientY: rect.top + Math.min(180, rect.height / 2) }
    : { clientX: 320, clientY: 180 };
}

/** Copy/paste chord (Cmd on macOS, Ctrl elsewhere). The typed letter decides; the physical key counts only when the layout types no Latin letter (ㅊ/ㅍ). */
export function nodeClipboardChord(event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): "copy" | "paste" | null {
  if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return null;
  const key = (event.key ?? "").toLowerCase();
  const letter = /^[a-z]$/.test(key) ? key : event.code === "KeyC" ? "c" : event.code === "KeyV" ? "v" : "";
  return letter === "c" ? "copy" : letter === "v" ? "paste" : null;
}

/** ContextMenu key or Shift+F10 opens the selection node menu; no other modifier combos. */
export function isNodeMenuKey(event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">): boolean {
  const noModifiers = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
  if (event.key === "ContextMenu") return noModifiers;
  return event.key === "F10" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

export const NODE_MENU_SIZE = { width: 216, height: 260 } as const;

/** Keeps the anchored menu inside the viewport with an 8px margin. */
export function clampNodeMenuAnchor(point: { x: number; y: number }, viewport: { width: number; height: number }): { x: number; y: number } {
  return {
    x: Math.max(8, Math.min(point.x, viewport.width - NODE_MENU_SIZE.width)),
    y: Math.max(8, Math.min(point.y, viewport.height - NODE_MENU_SIZE.height)),
  };
}

/** Anchors the menu near the node's bottom-left; flips above the node when it would overflow the viewport bottom. */
export function nodeMenuAnchorFromRect(rect: { left: number; top: number; right: number; bottom: number }, viewport: { width: number; height: number }): { x: number; y: number } {
  const x = rect.left + 16;
  const belowY = rect.bottom + 8;
  const fitsBelow = belowY + NODE_MENU_SIZE.height <= viewport.height;
  const y = fitsBelow ? belowY : rect.top - NODE_MENU_SIZE.height - 8;
  return clampNodeMenuAnchor({ x, y }, viewport);
}
