import { useSyncExternalStore } from "react";
import { openModalCount, subscribeOpenModals } from "./openModals";

/** An open modal dialog the primitives do not know about: a legacy dialog's aria-modal element, but not a closed native <dialog>. */
const LEGACY_MODAL = '[aria-modal="true"]:not(dialog:not([open]))';

const readDom = (): boolean => typeof document !== "undefined" && document.querySelector(LEGACY_MODAL) !== null;

let domOpen = false;
let observer: MutationObserver | null = null;
const listeners = new Set<() => void>();

const notify = () => { for (const listener of listeners) listener(); };

function startObserving(): void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
  domOpen = readDom();
  observer = new MutationObserver(() => {
    const next = readDom();
    if (next === domOpen) return;
    domOpen = next;
    notify();
  });
  // aria-modal on a dialog turning on or off, a <dialog> opening, or a dialog entering or leaving the tree.
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-modal", "open"] });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) startObserving();
  const stopRegistry = subscribeOpenModals(listener);
  return () => {
    stopRegistry();
    listeners.delete(listener);
    if (listeners.size === 0) { observer?.disconnect(); observer = null; }
  };
}

const getSnapshot = (): boolean => openModalCount() > 0 || (observer ? domOpen : readDom());

/**
 * Whether any modal is open: one of this folder's primitives, or a dialog from before the move that still marks itself aria-modal.
 * For things that must stand down under a modal (global shortcuts, a floating tray). False on the server.
 */
export function useAnyModalOpen(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
