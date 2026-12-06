import { useEffect, useSyncExternalStore } from "react";
import { attachConfirmHost, currentConfirm, currentConfirmId, settleConfirm, subscribeConfirm } from "../../lib/confirmQueue";
import type { ConfirmDialogModel, DialogOutcome } from "../../lib/runPlanDialogModel";

/**
 * The dialog host's side of `askConfirm`: while the component that calls this is mounted, asks are shown (one at a time);
 * `settle` is the user's answer. `askId` names the ask on screen: key the dialog on it, so the next ask never inherits the
 * last one's ceiling input, "don't ask again" tick or focus. Mount exactly one host (ConfirmHost, in the app).
 */
export function useConfirmDialog(): { model: ConfirmDialogModel | null; askId: number; settle: (ok: boolean, outcome?: DialogOutcome) => void } {
  useEffect(() => attachConfirmHost(), []);
  const model = useSyncExternalStore(subscribeConfirm, currentConfirm, () => null);
  const askId = useSyncExternalStore(subscribeConfirm, currentConfirmId, () => 0);
  return { model, askId, settle: settleConfirm };
}
