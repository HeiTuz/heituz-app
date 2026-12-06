import type { RunView, StepView } from "../../../shared/run/view";
import type { BatchCell, ImageNodeData } from "../store/storeDomainTypes";

export type ReviewedOutput = {
  readonly slot: number;
  readonly state: BatchCell["state"];
  readonly url: string | null;
  readonly step: StepView | null;
  readonly settings: Readonly<Record<string, unknown>> | null;
  readonly reasonCode: string | null;
};

/** The node owns output status; the ledger supplies evidence, never a second success state. */
export function reviewedOutputs(id: string, data: ImageNodeData, runs: readonly RunView[]): ReviewedOutput[] {
  const cells = data.batchCells ?? (data.batchImages?.length
    ? data.batchImages.map((image, slot) => ({ slot, state: "done" as const, url: image.url }))
    : data.imageUrl ? [{ slot: 0, state: "done" as const, url: data.imageUrl }]
    : data.status === "error" ? [{ slot: 0, state: data.ledgerHold ? "doubt" as const : "failed" as const }] : []);
  const steps = runs.flatMap(run => run.steps.filter(step => step.nodeId === id && step.nodeType === "image.generate"));
  const resultExecution = data.resultExecution;
  return cells.map(cell => {
    const filename = cell.url?.replace(/^\/generated\//, "");
    const retry = data.batchRetry;
    const retryIndex = retry?.slots.indexOf(cell.slot) ?? -1;
    const retryRun = retryIndex >= 0 ? runs.find(run => run.requestId === retry?.requestId) : null;
    const step = (filename ? steps.find(candidate => candidate.attempts.some(attempt =>
      attempt.result?.filename === filename || attempt.results.some(result => result.filename === filename))) : null)
      ?? (retryRun?.steps.filter(candidate => candidate.nodeId === id && candidate.nodeType === "image.generate")
        .sort((a, b) => a.ordinal - b.ordinal)[retryIndex] ?? null);
    const snapshot = step?.clientSnapshot;
    const request = snapshot?.request;
    const settings = request && typeof request === "object" && !Array.isArray(request) ? Object.fromEntries(Object.entries(request))
      : resultExecution && cell.url && resultExecution.result.url === cell.url
        ? Object.fromEntries(Object.entries(resultExecution.request)) : null;
    return { slot: cell.slot, state: cell.state, url: cell.state === "done" ? cell.url ?? null : null, step, settings, reasonCode: "reasonCode" in cell ? cell.reasonCode ?? null : null };
  });
}
