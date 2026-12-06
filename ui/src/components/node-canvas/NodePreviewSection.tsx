import { useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { ImageNodeData } from "../../store/storeTypes";
import { feedsSaveNode } from "../../lib/nodeSaveImages";

export function NodePreviewSection({ id, data, statusLabel, children }: {
  readonly id: string; readonly data: ImageNodeData; readonly statusLabel: string; readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const toSave = useAppStore(state => feedsSaveNode(id, state.graphNodes, state.graphEdges));
  const [expanded, setExpanded] = useState(false);
  const done = data.batchImages?.length ?? (data.imageUrl ? 1 : 0);
  const total = data.batchTotal ?? Math.max(data.n ?? 1, done);
  // Once the output feeds a save node, results are viewed there (the save node shows them, as ComfyUI's image
  // nodes do) and this node keeps a one-line summary. A node used on its own, or one that feeds only other nodes,
  // keeps its preview and its image picker: nothing else shows its images, so a retry's earlier output, an image
  // opened for editing or the eighth image of a batch would have nowhere to be seen.
  const summary = data.status !== "ready" ? statusLabel : done === 1 && total === 1
    ? t("node.sentDownstreamOne") : t("node.sentDownstream", { done, total });
  return <>
    {toSave ? <div className="node-preview-summary nodrag nokey" onKeyDown={event => {
      if (!["Escape", "Tab"].includes(event.key)) event.stopPropagation();
    }}>
      <span title={summary}>{summary}</span>
      <button type="button" className="btn" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? t("node.previewHide") : t("node.previewShow")}
      </button>
    </div> : null}
    {!toSave || expanded ? <div className={`image-node__preview${toSave ? " image-node__preview--peek" : ""}`}>{children}</div> : null}
  </>;
}
