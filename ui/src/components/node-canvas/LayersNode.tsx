import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { NodeProps } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { useAppStore, type GraphNode } from "../../store/useAppStore";
import { layersNodeFailureText } from "../../lib/layersNodeMessages";
import { splitInFlight, splitSourceOf, splitStateOf } from "../../lib/splitNode";
import { LayersNodeResult } from "./LayersNodeResult";
import { ImageOutputSockets, NodeSocket } from "./NodeSocket";

/**
 * One layers node saved by an earlier version (Seedream 5.5 layer decomposition): the layer decomposition lane is closed, so it only shows the result it holds.
 * Its output is one file of the result (the base image until another is chosen), so the nodes after it read it like any node's image. The whole result also
 * goes to a save node.
 */
export function LayersNode({ id, selected, data }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  // The picture wired in is read as a small value, so dragging or editing another node does not draw this one (and its list of up to 100 files) again.
  const source = useAppStore(useShallow((state) => splitSourceOf(state.graphNodes, state.graphEdges, id)));
  const check = useAppStore((state) => state.checkLayersNode);
  const split = useMemo(() => splitStateOf({ split: data.split }), [data.split]);
  const open = splitInFlight(split), requestId = split.requestId;
  // A graph that was saved while the request was open reads the request back (a GET) when it is opened; nothing is sent. A request this page is
  // making is left alone by the store.
  useEffect(() => { if (open && requestId) void check(id); }, [id, open, requestId, check]);
  const problem = source.ok === false && !open && split.items.length === 0 ? layersNodeFailureText(source.reason === "noSource" ? "NODE_SOURCE_NONE" : source.reason === "sourceEmpty" ? "NODE_SOURCE_EMPTY" : "NODE_SOURCE_UNSUPPORTED") : "";
  return <section className={`workflow-node layers-node${selected ? " is-selected" : ""}`} aria-label={t("layersNode.title")} data-testid="layers-node" data-state={split.state}>
    <header>{t("layersNode.title")}<small>{t("layersNode.lane")}</small></header>
    <div className="node-sockets"><NodeSocket id="source-in" media="image" label={t("layersNode.socketSource")} /></div>
    {problem ? <small className="split-node__notice" data-testid="layers-node-problem">{problem}</small> : null}
    <LayersNodeResult id={id} split={split} source={source} />
    <ImageOutputSockets />
  </section>;
}
