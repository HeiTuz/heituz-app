export type ComposerKeyEvent = {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  /** `KeyboardEvent.isComposing`: an IME (Hangul, Kana, Pinyin) is still building the character. */
  isComposing: boolean;
  keyCode?: number;
};

/** A touch keyboard has no Shift+Enter, so its Enter must stay a line break and the send button does the sending. */
export const TOUCH_KEYBOARD_QUERY = "(hover: none) and (pointer: coarse)";

/**
 * Whether this key press sends the message. Enter sends and Shift+Enter breaks the line; Cmd/Ctrl+Enter always sends.
 * An Enter that confirms an IME composition belongs to the text, not to the form: Safari reports it with isComposing already
 * false, so the legacy keyCode 229 is checked too.
 */
export function isComposerSendKey(event: ComposerKeyEvent, touchKeyboard: boolean): boolean {
  if (event.key !== "Enter") return false;
  if (event.isComposing || event.keyCode === 229) return false;
  if (event.metaKey || event.ctrlKey) return true;
  if (event.shiftKey || event.altKey) return false;
  return !touchKeyboard;
}

/** Sends on a send key and says so, so the caller can keep that Enter out of the text. */
export function sendOnComposerKey(event: ComposerKeyEvent, touchKeyboard: boolean, submit: () => void): boolean {
  if (!isComposerSendKey(event, touchKeyboard)) return false;
  submit();
  return true;
}
