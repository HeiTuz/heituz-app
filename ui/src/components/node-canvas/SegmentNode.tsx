import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { NodeProps } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { useAppStore, type GraphNode } from "../../store/useAppStore";
import { segmentNodeFailureText } from "../../lib/segmentNodeMessages";
import { splitInFlight, splitSourceOf, splitStateOf } from "../../lib/splitNode";
import { SegmentNodeResult } from "./SegmentNodeResult";
import { ImageOutputSockets, NodeSocket } from "./NodeSocket";

/**
 * One segment node (the cloud segmenter): reads the one image wired into it and cuts it into transparent pieces of people, clothes and objects. It runs on its
 * own button, never the image run, and sends the picture to the cloud only when that button is pressed. Its output is the one cut-out the user picks, copied into
 * the library as a plain image so the nodes after it read it like any node's image; the whole list also goes to a save node.
 */
export function SegmentNode({ id, selected, data }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  // The picture wired in is read as a small value, so dragging or editing another node does not draw this one (and its list of cut-outs) again.
  const source = useAppStore(useShallow((state) => splitSourceOf(state.graphNodes, state.graphEdges, id)));
  const check = useAppStore((state) => state.checkSegmentNode);
  const split = useMemo(() => splitStateOf({ split: data.split }, "cloud-segment"), [data.split]);
  const open = splitInFlight(split);
  // A graph that was saved while the segmentation was open reads the cloud's answer back (a GET) when it is opened; nothing is ever started from here.
  useEffect(() => { if (open) void check(id); }, [id, open, check]);
  const problem = source.ok === false && !open && split.items.length === 0
    ? segmentNodeFailureText(source.reason === "noSource" ? "NODE_SOURCE_NONE" : source.reason === "sourceEmpty" ? "NODE_SOURCE_EMPTY" : "NODE_SOURCE_UNSUPPORTED") : "";
  return <section className={`workflow-node segment-node${selected ? " is-selected" : ""}`} aria-label={t("segmentNode.title")} data-testid="segment-node" data-state={split.state}>
    <header>{t("segmentNode.title")}<small>{t("segmentNode.lane")}</small></header>
    <div className="node-sockets"><NodeSocket id="source-in" media="image" label={t("segmentNode.socketSource")} /></div>
    {problem ? <small className="split-node__notice" data-testid="segment-node-problem">{problem}</small> : null}
    <SegmentNodeResult id={id} split={split} source={source} promoting={data.pendingPhase === "promote"} />
    {/* Signed out is a first look too: the note that the picture goes to the cloud only on the button stays in view beside the sign-in. */}
    {split.state === "idle" || split.state === "signedOut" ? <small className="video-node__hint" data-testid="segment-node-hint">{t("segmentNode.runHint")}</small> : null}
    <ImageOutputSockets />
  </section>;
}
