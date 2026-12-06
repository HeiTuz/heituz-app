import type { RunView } from "./api-runs";
import { stepOutcome } from "./nodeRunPlan";
import type { BatchCell } from "../store/storeDomainTypes";

/** The prompt the step's request carried, as the engine recorded it with the run. */
function sentPrompt(step: RunView["steps"][number]): string | undefined {
  const request = (step.clientSnapshot as { request?: { prompt?: unknown } } | null)?.request;
  return typeof request?.prompt === "string" && request.prompt ? request.prompt : undefined;
}

export function nodeBatchView(fullRun: RunView, nodeId: string) {
  const steps = fullRun.steps.filter(step => step.nodeId === nodeId && step.nodeType === "image.generate");
  if (steps.length < 2) return null;
  const priority = ["doubt", "working", "failed", "skipped", "canceled", "dismissed", "done"];
  const first = priority.map(outcome => steps.find(step => stepOutcome(step) === outcome)).find(step => step !== undefined)!;
  const outcome = stepOutcome(first);
  const state: RunView["state"] = outcome === "doubt" ? "unknown" : outcome === "working" ? "running"
    : outcome === "failed" || outcome === "skipped" ? "failed" : outcome === "canceled" || outcome === "dismissed" ? "canceled" : "succeeded";
  const images = steps.flatMap(step => {
    const result = step.attempts.at(-1)?.result;
    const prompt = sentPrompt(step);
    return step.state === "succeeded" && result ? [{ nodeId: result.nodeId, url: `/generated/${result.filename}`, ...(prompt ? { prompt } : {}) }] : [];
  });
  return { images, run: { ...fullRun, state, steps: [first, ...steps.filter(step => step !== first)] } };
}

/**
 * The node's image steps as per-cell batch state: one cell per step, slot = ordinal order (never changes).
 * done cells carry the last attempt's result; failed cells carry the last attempt's reason, falling back to
 * the step's own reason (e.g. a skipped step that never dispatched).
 */
export function nodeBatchCells(fullRun: RunView, nodeId: string): BatchCell[] {
  const steps = fullRun.steps
    .filter(step => step.nodeId === nodeId && step.nodeType === "image.generate")
    .sort((a, b) => a.ordinal - b.ordinal);
  return steps.map((step, slot) => {
    const outcome = stepOutcome(step);
    // A dismissed cell reads as canceled: nothing holds it, and sending it again is what the user allowed when they dismissed it.
    const cell: BatchCell = { slot, state: outcome === "dismissed" ? "canceled" : outcome };
    if (outcome === "done") {
      const result = step.attempts.at(-1)?.result;
      if (result) {
        cell.url = `/generated/${result.filename}`;
        cell.nodeId = result.nodeId;
        const prompt = sentPrompt(step);
        if (prompt) cell.prompt = prompt;
      }
    } else if (outcome !== "working") {
      const attempt = step.attempts.at(-1);
      cell.reasonCode = attempt?.reasonCode ?? step.reasonCode ?? null;
      cell.reason = attempt?.reason ?? step.reason ?? null;
    }
    return cell;
  });
}

/**
 * Merges the cells of a per-cell retry run back into the base batch: `runCells[i]` lands on slot
 * `slots[i]` (the slot number is overwritten from `slots[i]`). Idempotent; the base length is kept and
 * slots without a run cell are left untouched.
 */
export function mergeRetryCells(base: BatchCell[], slots: number[], runCells: BatchCell[]): BatchCell[] {
  const bySlot = new Map<number, BatchCell>();
  slots.forEach((slot, i) => {
    const cell = runCells[i];
    if (cell) bySlot.set(slot, { ...cell, slot });
  });
  return base.map(cell => bySlot.get(cell.slot) ?? cell);
}
