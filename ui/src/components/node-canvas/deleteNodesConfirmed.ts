import { askConfirm } from "../../lib/confirmQueue";
import { deleteRunningNodesDialog } from "../../lib/manageDialogModel";
import { useAppStore } from "../../store/useAppStore";

/**
 * Deletes nodes, asking first when one of them is generating: deleting it stops the request, which may still be billed. An idle
 * delete goes straight through, and its undo toast is the safety net.
 */
export async function deleteNodesConfirmed(ids: readonly string[]): Promise<void> {
  if (!await mayDeleteNodes(ids)) return;
  useAppStore.getState().deleteNodes([...ids]);
}

/** The question alone, for an entry that deletes by itself once answered (the keyboard's Delete through React Flow). */
export async function mayDeleteNodes(ids: readonly string[]): Promise<boolean> {
  const running = useAppStore.getState().graphNodes.some((node) => ids.includes(node.id) && node.data?.pendingRequestId);
  return !running || askConfirm(deleteRunningNodesDialog());
}
