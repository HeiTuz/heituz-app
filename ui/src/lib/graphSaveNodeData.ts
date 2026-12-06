import { savedHold } from "./nodeLedgerHold";
import { splitNodeTypeOfCanvasNode } from "../../../shared/workflow/splitNodes";
import { splitOutputOf, splitStateOf, savedSplitStatus } from "./splitNode";
import { savedPromptNodeData } from "./workflowPrompt";
import type { ImageNodeData } from "../store/storeTypes";

/**
 * What a node's `data` is saved as. A request that is under way on this page does not survive a reload (nothing here is still waiting for it), so a
 * node that is `pending` or `reconciling` is saved as `empty` with its request kept as the recovery id, and the ledger or the history is asked
 * about it when the graph is opened.
 *
 * A split node (layers, segment) is the one exception to "empty": its request is its `split` field (`split.state`, `split.requestId`), which is what
 * a reopened node looks the request up by and what every reader of "is it working" asks (`splitInFlight`). Its `status` is only the display word for
 * that state and the output it holds, so it is saved as the word that goes with the result the node holds (`savedSplitStatus`), never as `empty` over a
 * result list. The request itself is saved untouched in `split`.
 */
export function sanitizeForSave(d: ImageNodeData): Record<string, unknown> {
  const safe = savedPromptNodeData(d);
  delete safe.referenceImages;
  // The MPW sentence feeds the text-save node after a reload (plans, copies, templates drop it); the phase is not saved, so a reloaded node has none.
  if (d.nodeType === "mpw" && (d.workflowPhase ?? "ready") === "ready" && d.workflowOutput) safe.workflowOutput = d.workflowOutput;
  delete safe.partialImageUrl;
  // Whether a lost submission is still being asked about is a fact about this page only; the ledger is asked again when the graph is opened.
  delete safe.runSubmission;
  // The attempt that holds the node is saved so a reopened graph can ask the ledger about it; "checking" is a transient flag.
  if (d.ledgerHold) safe.ledgerHold = savedHold(d.ledgerHold);
  const shouldSanitize = d.status === "pending" || d.status === "reconciling";
  if (!shouldSanitize) return safe;
  delete safe.falJob;
  const split = splitNodeTypeOfCanvasNode({ data: d as unknown as Record<string, unknown> }) !== null ? splitStateOf(d) : null;
  return {
    ...safe,
    status: split ? savedSplitStatus(split, splitOutputOf(split).imageUrl !== null) : "empty",
    pendingRequestId: null,
    recoveryRequestId: d.pendingRequestId ?? d.recoveryRequestId ?? null,
    pendingPhase: null,
    pendingStartedAt: null,
    error: undefined,
  };
}
