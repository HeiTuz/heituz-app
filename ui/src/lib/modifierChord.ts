import { desktopBridge } from "./desktopShell";

/** Command on Apple platforms, Ctrl elsewhere: the desktop shell says its platform, a browser says it through `navigator`. */
export function isApplePlatform(): boolean {
  const desktop = desktopBridge()?.platform;
  if (desktop) return desktop === "darwin";
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

/**
 * Whether a key event carries the platform's command modifier and not the other one. Ctrl+K on a Mac belongs to the text field (it deletes to the end
 * of the line), so a shortcut on "Cmd/Ctrl+K" takes Cmd there and Ctrl elsewhere, never both.
 */
export function hasCommandModifier(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey">, apple = isApplePlatform()): boolean {
  return apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}
