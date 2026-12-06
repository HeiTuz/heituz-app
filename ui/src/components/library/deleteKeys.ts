/** What a key press asks of the selected result: move it to the app trash, or (with Shift) delete it for good. */
export type DeleteIntent = "trash" | "permanent";

interface KeyLike {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly target: EventTarget | null;
}

/** A field the user types into: Backspace and Delete edit its text there and must never remove an image. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as { tagName?: string; isContentEditable?: boolean };
  if (node.isContentEditable === true) return true;
  return node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT";
}

/** Delete or Backspace (no Ctrl, Alt or Cmd) outside a text field; Shift makes it permanent. Null for every other key. */
export function deleteIntent(event: KeyLike): DeleteIntent | null {
  if (event.key !== "Delete" && event.key !== "Backspace") return null;
  if (event.altKey || event.ctrlKey || event.metaKey || isTypingTarget(event.target)) return null;
  return event.shiftKey ? "permanent" : "trash";
}
