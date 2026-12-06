import { retryPlanOf } from "../lib/batchRetry";
import { runNodePlanImpl } from "./storeNodeRunPlan";
import type { AppState } from "./storeTypes";
import type { ClientNodeId } from "../lib/graph";

type StoreSet = (p: Partial<AppState>) => void;
type StoreGet = () => AppState;

/**
 * "Retry failed cells only": turns the node's failed cells into a new plan (count = number of failed
 * slots) that still goes through the confirm dialog. Successes are left untouched; nothing resubmits
 * automatically.
 */
export async function retryFailedBatchCellsImpl(
  clientId: ClientNodeId, set: StoreSet, get: StoreGet,
): Promise<void> {
  const node = get().graphNodes.find((entry) => entry.id === clientId);
  const { slots } = retryPlanOf(node?.data.batchCells);
  if (!slots.length) return;
  const busy =
    get().nodeRunPlan !== null ||
    get().nodeBatchRunning ||
    node?.data.status === "pending" ||
    node?.data.status === "reconciling" ||
    Boolean(node?.data.ledgerHold);
  if (busy) return;
  await runNodePlanImpl(clientId, "upstream", set, get, undefined, {
    count: slots.length,
    retrySlots: slots,
    forceConfirm: true,
  });
}
