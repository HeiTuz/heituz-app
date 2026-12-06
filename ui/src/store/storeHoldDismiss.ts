import { dismissHolds, getRunByRequestId, previewHoldDismissal, restoreHoldDismissal } from "../lib/api-runs";
import { askConfirm } from "../lib/confirmQueue";
import { dismissDialogModel, type DismissDialogModel } from "../lib/holdDismissDialogModel";
import type { HoldDismissOrigin, HoldDismissResult } from "../../../shared/run/holdDismissal";
import { HOLD_DISMISS_MAX_ATTEMPTS, HOLD_DISMISS_MAX_CLOSURE } from "../../../shared/run/holdDismissLimits";
import { t } from "../i18n";
import type { NodeLedgerHold } from "../lib/nodeLedgerHold";
import { HOLD_UNDO_MS, holdUndoExpired, useHoldUndoStore } from "./holdUndoState";
import { refreshClassicHoldsImpl } from "./storeClassicHold";
import { refreshTemplateHoldsImpl } from "./storeFormRun";
import { applyLedgerRun } from "./storeLedgerRuns";
import type { AppState, GraphNode } from "./storeTypes";

type StoreSet = (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
type StoreGet = () => AppState;

/**
 * "Remove from the list of things to check", for all three kinds of request in doubt (the classic screens', the create form's and a
 * node's). The server decides what is covered: it adds the other images of the same request and the earlier requests of a chain, so the
 * list cannot bring back an earlier one. The user is shown that set in a dialog that says what removing does not do, and what is written
 * is exactly that set - if it would be more, the server refuses and nothing is written.
 *
 * Nothing is sent to a provider here. Dismissing is a record in the ledger; the request itself is not canceled or refunded.
 */

/** One decision at a time: pressing again while the dialog or the write is open cannot stack a second one. */
let dismissing = false;

export type DismissAsk = (model: DismissDialogModel) => Promise<boolean>;

const errorCode = (error: unknown): string | null => (error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : null);

function dismissErrorText(error: unknown): string {
  switch (errorCode(error)) {
    case "HOLD_DISMISS_CLOSURE_TOO_LARGE": return t("hold.dismiss.tooMany", { n: HOLD_DISMISS_MAX_CLOSURE });
    case "HOLD_CHANGED": return t("hold.dismiss.changed");
    case "HOLD_NOT_UNCERTAIN": return t("hold.dismiss.refusedBusy");
    default: return t("hold.dismiss.failed");
  }
}

/** True when the server answered (an HTTP error carries its status); false for a request that never got through (a dropped connection, a timeout). */
const answered = (error: unknown): boolean => Boolean(error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number");

/** The nodes of the open graph that the ledger held because of one of these attempts. */
function heldNodesOf(get: StoreGet, attemptIds: ReadonlySet<string>): GraphNode[] {
  return get().graphNodes.filter((node) => node.data.ledgerHold !== undefined && node.data.ledgerHold !== null && attemptIds.has(node.data.ledgerHold.attemptId));
}

/** Every list and every held node reads the ledger again, so none of them keeps showing what was dismissed. */
export async function refreshAfterDismissal(set: StoreSet, get: StoreGet, attemptIds: ReadonlySet<string>, written: boolean): Promise<void> {
  const nodes = heldNodesOf(get, attemptIds);
  await Promise.all([
    refreshClassicHoldsImpl(set, get),
    refreshTemplateHoldsImpl(set, get),
    ...nodes.map(async (node) => {
      const hold = node.data.ledgerHold;
      if (!hold) return;
      const run = await getRunByRequestId(hold.requestId).catch(() => null);
      set((state) => ({
        graphNodes: state.graphNodes.map((candidate) => {
          if (candidate.id !== node.id || candidate.data.ledgerHold?.attemptId !== hold.attemptId) return candidate;
          // The ledger's own view of the run says the attempt is dismissed. Without an answer the node is freed the way a canceled one is, but
          // only when something was written: a refused or empty dismissal must not free a node the ledger still holds.
          const adopted = run ? applyLedgerRun(candidate, run, hold.requestId) : null;
          if (adopted) return adopted;
          if (!written) return candidate;
          return { ...candidate, data: { ...candidate.data, ledgerHold: null, pendingRequestId: null, recoveryRequestId: null, error: undefined, errorInfo: null,
            status: candidate.data.imageUrl ? "ready" : "empty" } };
        }),
      }));
    }),
  ]);
  if (nodes.length > 0) get().scheduleGraphSave();
}

/**
 * Asks the server what removing these attempts would cover, asks the user, then writes exactly that. `skipped` counts rows the caller left
 * out because they are being checked right now (the dialog says so).
 */
export async function dismissHoldsImpl(
  attemptIds: readonly string[], origin: HoldDismissOrigin, set: StoreSet, get: StoreGet, ask: DismissAsk = askConfirm as DismissAsk, skipped = 0,
): Promise<void> {
  if (dismissing || attemptIds.length === 0) return;
  // The server takes this many at most and answers a longer list with a bare 400: say what the limit is before anything is asked.
  if (attemptIds.length > HOLD_DISMISS_MAX_ATTEMPTS) { get().showToast(t("hold.dismiss.tooMany", { n: HOLD_DISMISS_MAX_ATTEMPTS }), true); return; }
  dismissing = true;
  try {
    const preview = await previewHoldDismissal(attemptIds).catch((error: unknown) => {
      get().showToast(dismissErrorText(error), true);
      return null;
    });
    if (!preview) return;
    if (preview.closure.length === 0) {
      await refreshAfterDismissal(set, get, new Set(attemptIds), false);
      get().showToast(t("hold.dismiss.nothing"));
      return;
    }
    const model = dismissDialogModel(preview, { requested: attemptIds.length, skipped });
    if (!await ask(model)) return;
    let result: HoldDismissResult;
    try {
      result = await dismissHolds(attemptIds, model.attemptIds, origin);
    } catch (error) {
      get().showToast(dismissErrorText(error), true);
      await refreshAfterDismissal(set, get, new Set(attemptIds), false);
      return;
    }
    const dismissed = new Set(result.dismissed);
    const before = heldNodesOf(get, dismissed).flatMap((node): Array<readonly [string, NodeLedgerHold]> => (node.data.ledgerHold ? [[node.id, node.data.ledgerHold] as const] : []));
    await refreshAfterDismissal(set, get, dismissed, true);
    // The undo toast says how many were removed (and offers the way back); a decision that wrote nothing has neither.
    if (result.decisionId !== null) {
      useHoldUndoStore.setState({ pending: { decisionId: result.decisionId, count: result.dismissed.length, nodeHolds: before, expiresAt: Date.now() + HOLD_UNDO_MS } });
    } else {
      get().showToast(t("hold.dismiss.nothing"));
    }
  } finally {
    dismissing = false;
  }
}

/**
 * Undoes the dismissal the toast offers. The server refuses (409 HOLD_RESTORE_SUPERSEDED) once newer work about the same request exists,
 * because a hold put back over it would lock work that already moved on; the user is told, and the dismissal stands. After an undo the
 * lists and the held nodes read the ledger again; a node whose run cannot be read gets the hold it had before.
 */
export async function undoHoldDismissalImpl(set: StoreSet, get: StoreGet): Promise<void> {
  const pending = useHoldUndoStore.getState().pending;
  if (!pending) return;
  useHoldUndoStore.setState({ pending: null });
  let restored = false;
  try {
    await restoreHoldDismissal(pending.decisionId);
    restored = true;
    const nodes = new Map(pending.nodeHolds);
    await Promise.all([
      refreshClassicHoldsImpl(set, get),
      refreshTemplateHoldsImpl(set, get),
      ...[...nodes.entries()].map(async ([nodeId, hold]) => {
        const run = await getRunByRequestId(hold.requestId).catch(() => null);
        set((state) => ({
          graphNodes: state.graphNodes.map((candidate) => {
            if (candidate.id !== nodeId || candidate.data.ledgerHold) return candidate;
            const adopted = run ? applyLedgerRun(candidate, run, hold.requestId) : null;
            if (adopted?.data.ledgerHold) return adopted;
            // The ledger no longer holds it (it settled meanwhile) and said so, or could not be read: only the second puts the old hold back.
            return adopted ?? { ...candidate, data: { ...candidate.data, status: "error", ledgerHold: hold } };
          }),
        }));
      }),
    ]);
    if (nodes.size > 0) get().scheduleGraphSave();
    get().showToast(t("hold.dismiss.restored"));
  } catch (error) {
    const code = errorCode(error);
    // No answer from the server (the request never got through) while the window is still open: the offer stays, so pressing it again is a retry.
    // An answer (superseded, already restored, ...) is final, and so is a failure after the server already put it back.
    if (!restored && !answered(error) && !holdUndoExpired(pending, Date.now()) && useHoldUndoStore.getState().pending === null) useHoldUndoStore.setState({ pending });
    get().showToast(t(code === "HOLD_RESTORE_SUPERSEDED" ? "hold.dismiss.restoreSuperseded" : "hold.dismiss.restoreFailed"), true);
  }
}
