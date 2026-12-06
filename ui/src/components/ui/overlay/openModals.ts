import { useEffect } from "react";

/**
 * How many of the primitives in this folder (Modal, ConfirmDialog, Sheet) are open right now. useAnyModalOpen reads it together with the
 * [aria-modal="true"] elements of the dialogs that have not moved here yet. A module-level count, not React state: it is read from
 * outside any tree (a keyboard shortcut handler asks "is something modal open?").
 */
let openCount = 0;
const listeners = new Set<() => void>();

const notify = () => { for (const listener of listeners) listener(); };

export function registerOpenModal(): () => void {
  openCount += 1;
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openCount -= 1;
    notify();
  };
}

export const openModalCount = (): number => openCount;

export function subscribeOpenModals(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The primitives mount only while open, so being mounted is being open. */
export function useRegisterOpenModal(): void {
  useEffect(() => registerOpenModal(), []);
}
