import { memo, type CSSProperties } from "react";
import { type Node as FlowNode, type NodeProps } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { NodeReferenceLoader } from "./NodeReferenceLoader";
import { NodeSocket } from "./NodeSocket";
import { useNodeReferenceLoad } from "./useNodeReferenceLoad";
import { useAppStore } from "../../store/useAppStore";
import { referencePathsOf } from "../../../../shared/workflow/referencePaths";

export type ElementReferenceNodeData = Record<string, unknown> & {
  nodeType: "element-reference";
  elementId: string | null;
  elementName?: string;
  thumbnailUrl?: string | null;
  refCount: number;
  notesPreview?: string;
  missing: boolean;
  compact?: boolean;
  characterSheetReference?: "face" | "outfit";
};

type ElementReferenceFlowNode = FlowNode<ElementReferenceNodeData, "elementReferenceNode">;

function clearReference(id: string) {
  const state = useAppStore.getState();
  if (state.nodeRunPlan || state.nodeBatchRunning || !state.graphNodes.some(node => node.id === id)) return;
  state.recordGraphHistory("reference-clear");
  state.setGraphNodes(state.graphNodes.map(node => {
    if (node.id !== id) return node;
    const data: Record<string, unknown> & typeof node.data = { ...node.data };
    delete data.referencePaths; delete data.resolvedRevision;
    return { ...node, data: { ...data, elementId: null, elementName: undefined, notesPreview: "",
      thumbnailUrl: null, refCount: 0, missing: false } };
  }));
}

function ElementReferenceNodeImpl({ id, data, selected }: NodeProps<ElementReferenceFlowNode>) {
  const { t } = useI18n();
  const load = useNodeReferenceLoad(id);
  const binding = { ...load, hasReferences: Boolean(data.elementId || data.refCount || referencePathsOf(data.referencePaths)?.length),
    clear: () => { if (!load.disabled) { load.cancel(); clearReference(id); } } };
  const title = data.characterSheetReference === "face" ? t("workflow.characterSheet.faceReference")
    : data.characterSheetReference === "outfit" ? t("workflow.characterSheet.outfitReference")
      : data.elementName ?? t("nodeStudio.elementNode.untitled");
  return <div className={`element-reference-node${selected ? " is-selected" : ""}${data.missing ? " is-missing" : ""}${data.compact ? " is-compact" : ""}${binding.dragging ? " is-dropping" : ""}`}
    onDragOver={binding.onDragOver} onDragLeave={binding.onDragLeave} onDrop={binding.onDrop}
    style={{ "--element-thumb": data.thumbnailUrl ? `url(${JSON.stringify(data.thumbnailUrl)})` : "none" } as CSSProperties}>
    <div className="element-reference-node__header"><span className="element-reference-node__kind">{t(data.elementId ? "nodeStudio.elementNode.kind" : "node.loadImage")}</span><strong>{title}</strong></div>
    <div className="element-reference-node__body"><div className="element-reference-node__thumbnail" aria-hidden="true" />{!data.compact ? <div><span className="element-reference-node__ref-count">{t(data.refCount === 1 ? "nodeStudio.elementNode.referenceCountOne" : "nodeStudio.elementNode.referenceCount", { count: data.refCount })}</span>{data.notesPreview ? <p>{data.notesPreview}</p> : null}</div> : null}</div>
    {data.missing && data.elementId ? <p className="element-reference-node__warning" role="alert">{t("nodeStudio.elementNode.missing")}</p> : null}
    <NodeReferenceLoader binding={binding} />
    <NodeSocket id="refs" label={t("node.socketReferences")} output media="images" />
    <NodeSocket id="notes" label={t("nodeStudio.elementNode.notesOutput")} output />
  </div>;
}

export const ElementReferenceNode = memo(ElementReferenceNodeImpl);
