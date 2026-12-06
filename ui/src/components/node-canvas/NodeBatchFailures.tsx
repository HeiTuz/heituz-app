import { useI18n } from "../../i18n";
import type { BatchCell, ImageNodeData } from "../../store/storeTypes";
import type { ClientNodeId } from "../../lib/graph";
import { retryPlanOf } from "../../lib/batchRetry";
import { classifyBatchFailure, type BatchCellKind, type BatchCellNext } from "../../lib/batchFailureReason";
import { useAppStore } from "../../store/useAppStore";

type T = ReturnType<typeof useI18n>["t"];

function kindLabel(t: T, kind: BatchCellKind): string {
  switch (kind) {
    case "busy": return t("batchFailure.kind.busy");
    case "login": return t("batchFailure.kind.login");
    case "refused": return t("batchFailure.kind.refused");
    case "canceled": return t("batchFailure.kind.canceled");
    case "doubt": return t("batchFailure.kind.doubt");
    default: return t("batchFailure.kind.other");
  }
}

function nextLabel(t: T, next: BatchCellNext): string {
  switch (next) {
    case "wait-retry": return t("batchFailure.next.wait-retry");
    case "reconnect": return t("batchFailure.next.reconnect");
    case "edit-prompt": return t("batchFailure.next.edit-prompt");
    case "check-result": return t("batchFailure.next.check-result");
    case "fix-input": return t("batchFailure.next.fix-input");
    default: return t("batchFailure.next.retry");
  }
}

type FailedCell = BatchCell & { state: "failed" | "skipped" | "canceled" | "doubt" };
const isFailed = (cell: BatchCell): cell is FailedCell => cell.state !== "done" && cell.state !== "working";

const reasonTitle = (cell: BatchCell) => [cell.reasonCode, cell.reason].filter(Boolean).join(": ") || undefined;

/** The cells of a batch that did not succeed, each with its kind and the one action that helps, and "retry the failed cells only". */
export function NodeBatchFailures({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  const running = useAppStore(state => state.nodeRunPlan !== null || state.nodeBatchRunning);
  const cells = (data.batchCells ?? []).filter(isFailed);
  if (!cells.length) return null;
  const { slots, excluded } = retryPlanOf(data.batchCells);
  const blocked = running || data.status === "pending" || data.status === "reconciling" || Boolean(data.ledgerHold) || Boolean(data.runSubmission);
  return <div className="node-batch-failures nodrag nokey">
    <div role="list" aria-label={t("node.batchFailuresAria")}>
      {cells.map(cell => {
        const verdict = classifyBatchFailure({ outcome: cell.state, reasonCode: cell.reasonCode });
        return <div role="listitem" key={cell.slot} title={reasonTitle(cell)}>
          {t("batchFailure.cell", { slot: cell.slot + 1, kind: kindLabel(t, verdict.kind), next: nextLabel(t, verdict.next) })}
        </div>;
      })}
    </div>
    <button type="button" className="btn" disabled={blocked || !slots.length}
      onClick={() => { void useAppStore.getState().retryFailedBatchCells(id as ClientNodeId); }}>
      {t("batchFailure.retry", { n: slots.length })}
    </button>
    {excluded.length ? <small>{t("batchFailure.excluded", { list: excluded.map(item =>
      t("batchFailure.excludedItem", { kind: kindLabel(t, item.kind), count: item.count, next: nextLabel(t, item.next) })).join(" · ") })}</small> : null}
  </div>;
}
