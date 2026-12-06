import { getRunByRequestId, type RunView } from "../lib/api-runs";
import { buildNodeErrorInfo } from "../lib/nodeErrorInfo";
import { completedNodeData, type NodeRunSnapshot } from "../lib/nodeExecutionSnapshot";
import { holdFromRun } from "../lib/nodeLedgerHold";
import { markCreditsBilled } from "../lib/policyRefusal";
import { stepAsRun, stepOutcome } from "../lib/nodeRunPlan";
import { mergeRetryCells, nodeBatchCells, nodeBatchView } from "../lib/nodeBatchView";
import { t } from "../i18n";
import { billingOfValues } from "./anewBilling";
import type { GraphNode, ImageNodeData } from "./storeTypes";

/** What the execution ledger says about the requests a reloaded graph still waits on (none on any failure). */
export async function lookupLedgerRuns(requestKeys: string[]): Promise<Map<string, RunView>> {
  const found = new Map<string, RunView>();
  await Promise.all([...new Set(requestKeys)].map(async (key) => {
    try {
      const run = await getRunByRequestId(key);
      if (run) found.set(key, run);
    } catch { /* no ledger answer: the history match applies */ }
  }));
  return found;
}

export function clearedPending(data: ImageNodeData): ImageNodeData {
  return { ...data, pendingRequestId: null, recoveryRequestId: null, pendingPhase: null, pendingStartedAt: null, partialImageUrl: null, ledgerHold: null };
}

type FinishedResult = { nodeId: string; filename: string; width?: number; height?: number };

/**
 * Per-cell batch state for the node's latest data: a retry run (matched by its request id) has its cells
 * merged back into the base batch, otherwise the run's own cells win when there are several. Repeated
 * polling of the same run yields the same result (idempotent). Returns the fields to overwrite, or null
 * when the node keeps what it has.
 */
function batchFieldsOf(data: ImageNodeData, fullRun: RunView, nodeId: string):
  { batchCells: ImageNodeData["batchCells"]; batchImages: ImageNodeData["batchImages"]; batchTotal: number; batchRetry: ImageNodeData["batchRetry"] } | null {
  const retry = data.batchRetry;
  let cells;
  if (retry && retry.requestId === fullRun.requestId) {
    cells = mergeRetryCells(data.batchCells ?? [], retry.slots, nodeBatchCells(fullRun, nodeId));
  } else {
    const own = nodeBatchCells(fullRun, nodeId);
    if (own.length < 2) return null;
    cells = own;
  }
  if (!cells.length) return null;
  // The slot mapping outlives the run for as long as a retried cell may still change: a cell in doubt can be settled by "check
  // again" later, and that result has to land on its own slot, not replace the whole batch. Only a mapping that belongs to this
  // run is kept; every retried cell having an outcome ends it.
  const retried = retry && retry.requestId === fullRun.requestId ? retry : null;
  const open = retried?.slots.some((slot) => {
    const state = cells.find((cell) => cell.slot === slot)?.state;
    return state === "working" || state === "doubt";
  }) ?? false;
  const images = cells.flatMap((cell) => (cell.state === "done" && cell.url ? [{ nodeId: cell.nodeId ?? "", url: cell.url, ...(cell.prompt ? { prompt: cell.prompt } : {}) }] : []));
  return {
    batchCells: cells,
    batchImages: images.length ? images : undefined,
    batchTotal: cells.length,
    batchRetry: open ? retried : null,
  };
}

/** The real pixels the server measured, when it sent them. */
function sizeOf(source: { width?: number; height?: number }): { width?: number; height?: number } {
  return source.width && source.height ? { width: source.width, height: source.height } : {};
}

/** The stored result of a finished run: its own attempt's, or the earlier one it reused (a run with no attempt). */
function resultOf(run: RunView): FinishedResult | null {
  const step = run.steps[0];
  const own = step?.attempts.at(-1)?.result;
  if (own) return { nodeId: own.nodeId, filename: own.filename, ...sizeOf(own) };
  const reused = step?.reuse?.applied ? step.reuse.candidate : null;
  return reused ? { nodeId: reused.resultNodeId, filename: reused.resultFilename, ...sizeOf(reused) } : null;
}

function unknownNode(node: GraphNode, run: RunView): GraphNode {
  const err = Object.assign(new Error(t("toast.jobTrackingTimeout")), { code: "JOB_TRACKING_TIMEOUT" });
  const hold = holdFromRun(run);
  return { ...node, data: { ...clearedPending(node.data), status: "error", error: err.message, errorInfo: buildNodeErrorInfo(err), ledgerHold: hold } };
}

/**
 * A reloaded node adopts the ledger's verdict for its request. Finished work is restored with the
 * snapshot the app stored with the run (also for a run that took an earlier result and made no attempt
 * of its own); an outcome that is in doubt is shown as such, with no retry offered and nothing submitted,
 * and the attempt that holds the node is remembered for "check again" / "generate anew"; a run still in
 * flight is left alone for the normal reconciliation. `jobRequestId` is the id the node waits on; for a run of
 * several nodes it picks the node's own step.
 */
export function applyLedgerRun(node: GraphNode, fullRun: RunView, jobRequestId?: string): GraphNode | null {
  const adopted = adoptLedgerRun(node, fullRun, jobRequestId);
  // The ledger knows the request a lost submission was waiting on: nothing is left to ask about.
  const guard = node.data.runSubmission;
  if (!guard || guard.requestId !== fullRun.requestId) return adopted;
  const held = adopted ?? node;
  return { ...held, data: { ...held.data, runSubmission: null } };
}

function adoptLedgerRun(node: GraphNode, fullRun: RunView, jobRequestId?: string): GraphNode | null {
  // A run of several nodes is read one step at a time: the one the node waits on.
  const batch = nodeBatchView(fullRun, node.id);
  const run = batch?.run ?? (jobRequestId ? stepAsRun(fullRun, jobRequestId) : fullRun);
  if (batch) node = { ...node, data: { ...node.data, batchImages: batch.images, batchTotal: batch.run.steps.length } };
  // Per-cell state wins over the legacy batch fields (also for a single-step retry run, which nodeBatchView
  // ignores), in every branch below: a retry still working or in doubt keeps the cells it merged.
  const cellFields = batchFieldsOf(node.data, fullRun, node.id);
  if (cellFields) node = { ...node, data: { ...node.data, ...cellFields } };
  const step = run.steps[0];
  const attempt = step?.attempts.at(-1);
  const data = node.data;
  const finished = run.state === "succeeded" ? resultOf(run) : null;
  if (finished) {
    const result = { nodeId: finished.nodeId, url: `/generated/${finished.filename}`, requestId: run.requestId, ...sizeOf(finished) };
    const snapshot = step?.clientSnapshot as NodeRunSnapshot | null | undefined;
    if (snapshot?.request) return { ...node, data: completedNodeData(data, result, snapshot) };
    const imagePixels = result.width && result.height ? { url: result.url, width: result.width, height: result.height } : undefined;
    return { ...node, data: { ...clearedPending(data), status: "ready", imageUrl: result.url, serverNodeId: result.nodeId, error: undefined, errorInfo: null, imagePixels } };
  }
  // The user dismissed it from the list of things to check: the ledger still says unknown, but nothing is waiting on it and the node is free.
  // It reads as a canceled run: whatever image the node had stays, and the old error does not come back on a reload.
  if (step && stepOutcome(step) === "dismissed") return { ...node, data: { ...clearedPending(data), status: data.imageUrl ? "ready" : "empty", error: undefined, errorInfo: null } };
  if (run.state === "unknown" || holdFromRun(run)) return unknownNode(node, run);
  if (run.state === "failed") {
    const billing = attempt ? billingOfValues({ provider: attempt.provider, model: attempt.model }) : null;
    const err = markCreditsBilled(Object.assign(new Error(attempt?.reason || t("toast.nodeCreateFailed")), { code: attempt?.reasonCode ?? undefined }), billing);
    return { ...node, data: { ...clearedPending(data), status: "error", error: err.message, errorInfo: buildNodeErrorInfo(err) } };
  }
  if (run.state === "canceled") {
    return { ...node, data: { ...clearedPending(data), status: data.imageUrl ? "ready" : "empty", error: undefined, errorInfo: null } };
  }
  return batch || cellFields ? { ...node, data: { ...node.data, status: "pending", pendingRequestId: jobRequestId ?? fullRun.requestId,
    recoveryRequestId: jobRequestId ?? fullRun.requestId } } : null;
}
