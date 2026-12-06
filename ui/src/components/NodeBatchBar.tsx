import { Panel } from "@xyflow/react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { useConfirmedNodeBatchRun } from "./node-canvas/useConfirmedNodeBatchRun";
import {
  getUnselectedDownstreamIds,
  nodeHasImage,
} from "../lib/nodeBatch";

export function NodeBatchBar() {
  const { t } = useI18n();
  const nodes = useAppStore((s) => s.graphNodes);
  const edges = useAppStore((s) => s.graphEdges);
  const nodeBatchRunning = useAppStore((s) => s.nodeBatchRunning);
  const nodeBatchStopping = useAppStore((s) => s.nodeBatchStopping);
  const selectAllGraphNodes = useAppStore((s) => s.selectAllGraphNodes);
  const clearNodeSelection = useAppStore((s) => s.clearNodeSelection);
  const run = useConfirmedNodeBatchRun(true);
  const cancelNodeBatch = useAppStore((s) => s.cancelNodeBatch);
  const disconnectEdges = useAppStore((s) => s.disconnectEdges);

  const selectedIds = nodes.filter((n) => n.selected).map((n) => n.id);
  const selectedEdgeIds = edges.filter((edge) => edge.selected).map((edge) => edge.id);
  const selectedSet = new Set(selectedIds);
  // Element reference nodes are inputs, not generation targets — exclude from
  // the missing-image count (Socrates B4).
  const missingCount = nodes.filter((n) => selectedSet.has(n.id) && n.type !== "elementReferenceNode" && !nodeHasImage(n)).length;
  const staleImpact = getUnselectedDownstreamIds(edges, selectedIds).length;

  // One selected node already has its own generate button and the top "Run"; the bar is for acting on several at once.
  const multiple = selectedIds.length >= 2;
  if (!multiple && selectedEdgeIds.length === 0) return null;
  return (
    <Panel position="top-center" className="node-batch-bar nodrag">
      <button type="button" onClick={selectAllGraphNodes} disabled={nodes.length === 0}>
        {t("nodeBatch.selectAll")}
      </button>
      {selectedEdgeIds.length > 0 ? (
        <button
          type="button"
          className="node-batch-bar__danger"
          onClick={() => disconnectEdges(selectedEdgeIds)}
          title={t("edge.disconnectTitle")}
          aria-label={t("edge.disconnectTitle")}
        >
          {t("edge.disconnect")}
        </button>
      ) : null}
      {multiple ? (
        <>
          <span className="node-batch-bar__meta" title={t("nodeBatch.summaryTitle")}>
            {t("nodeBatch.summary", {
              selected: selectedIds.length,
              missing: missingCount,
              stale: staleImpact,
            })}
          </span>
          <button type="button" onClick={() => run("missing-only")} disabled={nodeBatchRunning}>
            {t("nodeBatch.generateMissing")}
          </button>
          <button type="button" onClick={() => run("regenerate-all")} disabled={nodeBatchRunning}>
            {t("nodeBatch.regenerateSelected")}
          </button>
          {nodeBatchRunning ? (
            <button type="button" onClick={cancelNodeBatch} disabled={nodeBatchStopping}>
              {nodeBatchStopping ? t("nodeBatch.stopping") : t("nodeBatch.stopRemaining")}
            </button>
          ) : null}
          <button type="button" onClick={clearNodeSelection} disabled={nodeBatchRunning}>
            {t("nodeBatch.clear")}
          </button>
        </>
      ) : null}
    </Panel>
  );
}
