import { create } from "zustand";
import type { NodeLedgerHold } from "../lib/nodeLedgerHold";

/**
 * The one dismissal that can still be undone, for the few seconds the toast stays. Kept apart from the actions (storeHoldDismiss.ts) so the
 * toast only reads it. There is only ever one: a newer dismissal replaces it, and an older one cannot be undone from the screen any more
 * (the ledger still allows it; nothing in the app asks it to).
 */
export const HOLD_UNDO_MS = 10_000;

export interface HoldUndo {
  readonly decisionId: string;
  readonly count: number;
  /** The hold each open node had before it was dismissed: what an undo puts back if the ledger cannot be read. */
  readonly nodeHolds: ReadonlyArray<readonly [string, NodeLedgerHold]>;
  readonly expiresAt: number;
}

export interface HoldUndoState {
  readonly pending: HoldUndo | null;
}

export const useHoldUndoStore = create<HoldUndoState>(() => ({ pending: null }));

/** True once the undo window is over. A pure function of the two times, so no timer has to be waited for in a test. */
export const holdUndoExpired = (pending: Pick<HoldUndo, "expiresAt">, now: number): boolean => now >= pending.expiresAt;
