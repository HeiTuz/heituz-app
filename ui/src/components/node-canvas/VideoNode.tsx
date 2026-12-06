import type { NodeProps } from "@xyflow/react";
import { VIDEO_ASPECT_RATIOS, VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_MAX_REFERENCE_IMAGES, VIDEO_NODE_MODEL, VIDEO_RESOLUTIONS } from "../../../../shared/workflow/videoNode";
import { imgHandleOf } from "../../../../shared/workflow/edgePorts";
import { useI18n } from "../../i18n";
import { useAppStore, type GraphNode } from "../../store/useAppStore";
import { planVideoNode, videoPromptOf, videoRoleOf, videoSlotCount } from "../../lib/grokVideoNode";
import { setVideoNodeImageCount, setVideoNodeOption, setVideoNodeRole } from "../../lib/videoNodeEdit";
import { videoFailureText } from "../../lib/videoNodeMessages";
import { incomingPromptEdge } from "../../lib/workflowPrompt";
import { NodeSocket } from "./NodeSocket";
import { VideoNodeResult } from "./VideoNodeResult";

const stopKeys = (event: React.KeyboardEvent): void => { if (!["Escape", "Tab"].includes(event.key)) event.stopPropagation(); };

/**
 * Grok Video 1.5 on the subscription lane: a fixed-model node with a text input, prepared images (a first frame, or up to
 * 14 references) and duration, resolution and aspect options. It runs on its own button through the classic video request;
 * the image run buttons skip it.
 */
export function VideoNode({ id, selected, data }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes), edges = useAppStore((state) => state.graphEdges);
  const updatePrompt = useAppStore((state) => state.updateNodePrompt);
  const node = nodes.find((entry) => entry.id === id);
  const busy = data.status === "pending" || data.status === "reconciling";
  const role = videoRoleOf(node ?? { data } as GraphNode);
  const slots = node ? videoSlotCount(node, edges) : 1;
  const linked = Boolean(incomingPromptEdge(edges, id));
  const prompt = node ? videoPromptOf(nodes, edges, node) : { text: "" };
  const check = planVideoNode(nodes, edges, id);
  const problem = check.ok || (check.reason === "prompt" && !linked) ? "" : videoFailureText(check.reason, check.slot);
  const shown = "text" in prompt ? prompt.text : "";
  return <section className={`workflow-node video-node${selected ? " is-selected" : ""}`} aria-label={t("videoNode.title")} data-testid="video-node">
    <header>{t("videoNode.title")}<small>{t("videoNode.lane")}</small></header>
    <small className="video-node__model" data-testid="video-node-model">{VIDEO_NODE_MODEL}</small>
    <div className="node-sockets" data-dense={slots >= 5 ? "true" : undefined}>
      <NodeSocket id="prompt-in" label={t("node.socketPrompt")} />
      {Array.from({ length: slots }, (_, i) => i + 1).map((slot) => (
        <NodeSocket key={slot} id={imgHandleOf(slot)} slot={slot} media="image"
          label={role === "start" && slot === 1 ? t("videoNode.socketFirstFrame") : imgHandleOf(slot)} />
      ))}
    </div>
    <textarea className="nodrag nowheel nokey" value={linked ? shown : data.prompt} readOnly={linked} disabled={busy}
      placeholder={linked ? t("videoNode.promptLinked") : t("videoNode.promptPlaceholder")} aria-label={t("videoNode.promptLabel")}
      onChange={(event) => updatePrompt(id, event.target.value)} onKeyDown={stopKeys} data-testid="video-node-prompt" />
    <div className="video-node__options nodrag nokey" onKeyDown={stopKeys}>
      <label>{t("videoNode.imageRole")}<select value={role} disabled={busy} data-testid="video-node-role" onChange={(event) => setVideoNodeRole(id, event.target.value === "reference" ? "reference" : "start")}>
        <option value="start">{t("videoNode.roleStart")}</option><option value="reference">{t("videoNode.roleReference")}</option></select></label>
      {role === "reference" ? <label>{t("videoNode.imageCount")}<select value={slots} disabled={busy} data-testid="video-node-count" onChange={(event) => setVideoNodeImageCount(id, Number(event.target.value))}>
        {Array.from({ length: VIDEO_MAX_REFERENCE_IMAGES }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}</select></label> : null}
      <label>{t("videoNode.duration")}<input type="number" min={VIDEO_DURATION_MIN} max={VIDEO_DURATION_MAX} step={1} value={data.videoDuration ?? 6} disabled={busy} data-testid="video-node-duration"
        onChange={(event) => setVideoNodeOption(id, { videoDuration: Math.round(Number(event.target.value)) })} /></label>
      <label>{t("videoNode.resolution")}<select value={data.videoResolution ?? "720p"} disabled={busy} data-testid="video-node-resolution"
        onChange={(event) => setVideoNodeOption(id, { videoResolution: event.target.value as (typeof VIDEO_RESOLUTIONS)[number] })}>
        {VIDEO_RESOLUTIONS.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <label>{t("videoNode.aspect")}<select value={data.videoAspectRatio ?? "auto"} disabled={busy} data-testid="video-node-aspect"
        onChange={(event) => setVideoNodeOption(id, { videoAspectRatio: event.target.value as (typeof VIDEO_ASPECT_RATIOS)[number] })}>
        {VIDEO_ASPECT_RATIOS.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
    </div>
    {problem ? <small className="video-node__problem" role="status" data-testid="video-node-problem">{problem}</small> : null}
    <VideoNodeResult id={id} data={data} />
    <small className="video-node__hint">{t("videoNode.runHint")}</small>
    <NodeSocket id="video-out" label={t("videoNode.socketVideo")} output media="video" />
  </section>;
}
