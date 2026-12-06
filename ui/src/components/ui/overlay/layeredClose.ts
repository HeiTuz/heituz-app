import { useRef } from "react";
import type { CloseReason } from "../../../hooks/useModalFocus";
import { handEscapeToLegacyDialog } from "../../../lib/insideDialog";

/**
 * One close request per Escape press, for a primitive that sits in two stacks.
 *
 * - astryx's layer stack dismisses exactly one layer per press, the topmost astryx one (a menu opened inside the dialog goes before it, a
 *   ConfirmDialog opened over it goes before it). Its call arrives as the astryx component's onOpenChange(false). It decides.
 * - the shared useModalFocus stack is what the legacy dialogs use. The primitives join it so that a legacy dialog UNDER one stays quiet on
 *   Escape and Tab (only the topmost entry reacts). That hook's own close call is not used to decide: once P2d's guard is in, the hook stands down
 *   whenever astryx already took the press (event.defaultPrevented), so it would never speak for a dialog that is on top.
 *
 * What astryx cannot see is a legacy dialog opened over the primitive afterwards: the press still reaches the primitive's layer, and the primitive must
 * leave it to the legacy dialog. That dialog is found in the page (an aria-modal element that was not there when the primitive opened). Because astryx has
 * already prevented the press, the primitive marks it as handed over (`handEscapeToLegacyDialog`), which is what lets the legacy dialog's guard take it.
 *
 * The close itself is deferred until the press has been dispatched to every listener. React flushes a native listener's state update before
 * the next listener runs, which would pop this dialog off the shared stack and let the legacy dialog beneath it hear the same Escape.
 * A close that has no keyboard behind it (a press on the scrim, the browser's own close request) goes straight through.
 */
export interface LayeredDismiss {
  /** Pass to useModalFocus as its onClose. It only holds the primitive's place in the shared stack. */
  readonly fromLegacyStack: (reason?: CloseReason) => void;
  /** Pass to the astryx component's onOpenChange. */
  readonly fromAstryx: (open: boolean) => unknown;
}

export interface LayeredDismissSource {
  readonly onClose: (reason: CloseReason) => void;
  /** False for a dialog that must be answered (purpose "required"): Escape closes nothing. */
  readonly escapeCloses: boolean;
}

export interface LayeredEnvironment {
  /** The event being dispatched right now (window.event), if any. */
  readonly currentEvent: () => Event | null;
  /** A legacy modal opened after this primitive did. */
  readonly legacyModalAbove: () => boolean;
  /** Runs after the current event has been dispatched to every listener. */
  readonly afterDispatch: (run: () => void) => void;
}

const LEGACY_MODAL = '[aria-modal="true"]';
/** A legacy dialog is an in-tree aria-modal element; the primitives' own dialogs are native <dialog>s (their aria-modal is not a legacy dialog). */
const legacyModals = (): Element[] => (typeof document === "undefined" ? [] : [...document.querySelectorAll(LEGACY_MODAL)].filter((element) => element.closest("dialog") === null));

/**
 * Whether a legacy dialog has opened since `before` was taken. A dialog that is still there but as a new element (its step was re-keyed, so React
 * replaced the node) is not a new dialog: one that disappeared pays for one that appeared, and only more new ones than gone ones means a dialog opened.
 * Without that, a replaced element looks like a dialog opened over the primitive and the primitive would never close on Escape again.
 */
export function legacyAboveOf(before: ReadonlySet<Element>, current: readonly Element[]): boolean {
  const appeared = current.filter((element) => !before.has(element)).length;
  const kept = current.length - appeared;
  const gone = before.size - kept;
  return appeared > gone;
}

export function createDefaultEnvironment(): LayeredEnvironment {
  const before = new Set(legacyModals());
  return {
    currentEvent: () => (typeof window === "undefined" ? null : ((window as Window & { event?: Event }).event ?? null)),
    legacyModalAbove: () => legacyAboveOf(before, legacyModals()),
    afterDispatch: (run) => { setTimeout(run, 0); },
  };
}

export function createLayeredDismiss(read: () => LayeredDismissSource, env: LayeredEnvironment): LayeredDismiss {
  return {
    fromLegacyStack(reason) {
      if (reason === undefined || reason === "escape") return;
      read().onClose(reason);
    },
    fromAstryx(open) {
      if (open) return undefined;
      const { onClose, escapeCloses } = read();
      const press = env.currentEvent();
      if (press?.type === "keydown" || press?.type === "cancel") {
        if (env.legacyModalAbove()) {
          // astryx has prevented this press. Say it was left to the legacy dialog, or that dialog's own guard reads the prevention as "taken"
          // and neither dialog closes (a dialog the user cannot dismiss).
          handEscapeToLegacyDialog(press);
          return undefined;
        }
        if (escapeCloses) env.afterDispatch(() => onClose("escape"));
        return undefined;
      }
      onClose(press ? "outsidePointer" : "programmatic");
      return undefined;
    },
  };
}

export function useLayeredDismiss(onClose: (reason: CloseReason) => void, escapeCloses: boolean): LayeredDismiss {
  const latest = useRef<LayeredDismissSource>({ onClose, escapeCloses });
  latest.current = { onClose, escapeCloses };
  const dismiss = useRef<LayeredDismiss | null>(null);
  dismiss.current ??= createLayeredDismiss(() => latest.current, createDefaultEnvironment());
  return dismiss.current;
}
