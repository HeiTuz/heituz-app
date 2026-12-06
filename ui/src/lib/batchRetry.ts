import { classifyBatchFailure, type BatchCellKind, type BatchCellNext } from "./batchFailureReason";
import type { BatchCell } from "../store/storeDomainTypes";

/**
 * What a "retry failed cells only" run should cover: the slots worth resending (retryable failures,
 * ascending), and the ones deliberately left out, grouped by failure kind in a fixed order. Pure function.
 */
const KIND_ORDER: readonly BatchCellKind[] = ["refused", "login", "doubt", "other", "busy", "canceled"];

export function retryPlanOf(
  cells: BatchCell[] | undefined,
): { slots: number[]; excluded: { kind: BatchCellKind; next: BatchCellNext; count: number }[] } {
  const slots: number[] = [];
  const excludedCounts = new Map<BatchCellKind, { next: BatchCellNext; count: number }>();
  for (const cell of cells ?? []) {
    if (cell.state === "done" || cell.state === "working") continue;
    const verdict = classifyBatchFailure({
      outcome: cell.state === "skipped" ? "skipped" : cell.state,
      reasonCode: cell.reasonCode,
    });
    if (verdict.retryable) slots.push(cell.slot);
    else excludedCounts.set(verdict.kind, { next: excludedCounts.get(verdict.kind)?.next ?? verdict.next, count: (excludedCounts.get(verdict.kind)?.count ?? 0) + 1 });
  }
  slots.sort((a, b) => a - b);
  const excluded = KIND_ORDER.filter((kind) => excludedCounts.has(kind)).map((kind) => ({ kind, ...excludedCounts.get(kind)! }));
  return { slots, excluded };
}
