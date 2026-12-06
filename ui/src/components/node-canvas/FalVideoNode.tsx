import type { NodeProps } from "@xyflow/react";
import { FAL_VIDEO_SPECS, isFalVideoModel } from "../../../../shared/video/falVideo";
import { imgHandleOf } from "../../../../shared/workflow/edgePorts";
import { useI18n } from "../../i18n";
import { useAppStore, type GraphNode } from "../../store/useAppStore";
import { slottedEdges, videoPromptOf } from "../../lib/grokVideoNode";
import { incomingPromptEdge } from "../../lib/workflowPrompt";
import { FalVideoNodeResult } from "./FalVideoNodeResult";
import { NodeSocket } from "./NodeSocket";

/**
 * A fal video node saved by an earlier version: read-only. It keeps its sockets (so the saved edges still draw), its prompt and the clip
 * it made, with the download. The fal video lane is closed, so nothing here sends a request.
 */
export function FalVideoNode({ id, selected, data }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes), edges = useAppStore((state) => state.graphEdges);
  const node = nodes.find((entry) => entry.id === id);
  const spec = isFalVideoModel(data.falModel) ? FAL_VIDEO_SPECS[data.falModel] : null;
  const label = spec?.label ?? data.falModel ?? "";
  const linked = Boolean(incomingPromptEdge(edges, id));
  const prompt = node ? videoPromptOf(nodes, edges, node) : { text: "" };
  const endSocket = Boolean(spec?.endFrame) || slottedEdges(edges, id).some(({ slot }) => slot === 2);
  return <section className={`workflow-node video-node${selected ? " is-selected" : ""}`} aria-label={label} data-testid="fal-video-node" data-model={data.falModel}>
    <header>{label}<small>{t("falVideoNode.lane")}</small></header>
    <div className="node-sockets">
      <NodeSocket id="prompt-in" label={t("node.socketPrompt")} />
      <NodeSocket id={imgHandleOf(1)} slot={1} media="image" label={t("videoNode.socketFirstFrame")} />
      {endSocket ? <NodeSocket id={imgHandleOf(2)} slot={2} media="image" label={t("falVideoNode.socketLastFrame")} /> : null}
    </div>
    <textarea className="nodrag nowheel nokey" value={linked ? ("text" in prompt ? prompt.text : "") : data.prompt} readOnly aria-label={t("videoNode.promptLabel")} data-testid="fal-video-prompt" />
    <FalVideoNodeResult data={data} />
    <NodeSocket id="video-out" label={t("videoNode.socketVideo")} output media="video" />
  </section>;
}
