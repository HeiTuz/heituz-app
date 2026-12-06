import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useIsMobile } from "../../hooks/useIsMobile";
import { hasCommandModifier } from "../../lib/modifierChord";
import { useAnyModalOpen } from "../ui";

// The menu, its items and the astryx palette are one chunk, fetched the first time the shortcut is pressed.
const LazyCommandMenu = lazy(() => import("./CommandMenu"));

/**
 * Cmd/Ctrl+K opens the command menu from 801px up. Nothing happens on a phone, and nothing while a modal is open (the key goes to the modal).
 * The menu's code is not loaded until the first press.
 */
export function CommandMenuHost() {
  const isMobile = useIsMobile();
  const modalOpen = useAnyModalOpen();
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const onOpenChange = useCallback((next: boolean) => setOpen(next), []);
  useEffect(() => {
    if (isMobile || modalOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (!hasCommandModifier(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setLoaded(true);
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    // The listener is on (a test, or anything waiting for the shortcut, reads this instead of pressing the key until something happens).
    document.documentElement.dataset.commandMenu = "ready";
    return () => {
      window.removeEventListener("keydown", onKey);
      delete document.documentElement.dataset.commandMenu;
    };
  }, [isMobile, modalOpen]);
  // A phone-width window closes the menu. (A modal that opens while it is open only takes the shortcut away; the menu itself is a dialog the
  // modal count sees, so it cannot be hidden by that count.)
  const visible = open && !isMobile;
  return loaded ? <Suspense fallback={null}><LazyCommandMenu open={visible} onOpenChange={onOpenChange} /></Suspense> : null;
}
