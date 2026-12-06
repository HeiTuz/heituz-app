import { memo, useMemo } from "react";
import type { NodeProps } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { useAppStore, type GraphNode } from "../../store/useAppStore";
import { pickBindingOf, pickIncomingOfCanvas, pickIndexOf, pickUpstreamFromSplit, resolvePick, type PickCandidate } from "../../../../shared/workflow/pickNode";
import { splitNodeTypeOfCanvasNode } from "../../../../shared/workflow/splitNodes";
import { generatedUrlOf, splitStateOf, type SplitItem } from "../../lib/splitNode";
import { CheckIcon } from "../controls/CheckIcon";
import { NodeSocket } from "./NodeSocket";
import { SplitNodeStatus } from "./SplitNodeStatus";
import { SplitThumb } from "./SplitThumb";
import { useBusyItem } from "./useBusyItem";

type Translate = ReturnType<typeof useI18n>["t"];

/** The words an item goes by on a pick node: the same as on the split node it comes from (a layer's number counts from the first layer, not the base image). */
function itemLabel(t: Translate, candidate: PickCandidate, item: SplitItem | undefined): string {
  if (candidate.role === "base") return t("layers.base");
  if (item?.name) return item.name;
  return candidate.role === "layer" ? t("layers.layerNumber", { index: String(Math.max(1, candidate.index - 1)) }) : t("segmentNode.pieceNumber", { index: String(candidate.index) });
}

/**
 * One pick node (image.pick): reads the result list of one layers or segment node and hands exactly one of its results to the next nodes, as a plain library image.
 * It makes nothing and costs nothing, so it has no run button: the click on a result is the whole action. What it shows follows one judgement (shared `resolvePick`):
 * the result handed on is marked with the accent border and a check, and a node that is not handed anything says why in amber (the result changed, or the node
 * was set to a number but never chosen on this result) with the one click that binds it again. It never picks another result by itself.
 */
export const PickNode = memo(function PickNode({ id, selected, data }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  const choose = useAppStore((state) => state.choosePickItem);
  // The node it reads is watched as small values (its id, its kind and its result), so dragging or editing another node does not draw this one again.
  const sourceId = useAppStore((state) => pickIncomingOfCanvas(state.graphEdges, id));
  const kind = useAppStore((state) => {
    const source = sourceId === null ? undefined : state.graphNodes.find((node) => node.id === sourceId);
    return source ? splitNodeTypeOfCanvasNode(source) : null;
  });
  const rawSplit = useAppStore((state) => (sourceId === null ? undefined : state.graphNodes.find((node) => node.id === sourceId)?.data.split));
  const upstream = useMemo(() => (sourceId !== null && kind !== null ? pickUpstreamFromSplit(sourceId, kind, rawSplit) : null), [sourceId, kind, rawSplit]);
  const items = useMemo(() => new Map(splitStateOf({ split: rawSplit }, kind === "image.segment" ? "cloud-segment" : "kie-layers").items.map((item) => [item.filename, item])), [rawSplit, kind]);
  const index = pickIndexOf(data as unknown as Record<string, unknown>);
  const view = useMemo(() => resolvePick(upstream, index, pickBindingOf(data as unknown as Record<string, unknown>)), [upstream, index, data]);
  const running = upstream?.state === "submitting" || upstream?.state === "running";
  const promoting = data.pendingPhase === "promote";
  const [clicked, chooseItem] = useBusyItem<number>();
  const label = (candidate: PickCandidate) => itemLabel(t, candidate, items.get(candidate.filename));
  const handed = view.candidates.find((candidate) => candidate.file === view.file);
  const bindAgain = (view.state === "stale" || view.state === "unbound") && view.criterion !== null;
  const note = view.state === "noSource" ? { kind: "hint", text: t("pickNode.noSource") }
    : view.state === "noResult" ? { kind: "hint", text: t("pickNode.noResult") }
      // While the node it reads is running or a cut-out is being copied, the line above says what to wait for: "click a result" would ask for a click the node ignores.
      : view.state === "unpicked" ? (running || promoting ? null : { kind: "hint", text: t("pickNode.unpicked") })
        : view.state === "stale" ? { kind: "notice", text: t("pickNode.stale") }
          : view.state === "unbound" ? { kind: "notice", text: t("pickNode.unbound", { label: view.criterion ? label(view.criterion) : "" }) }
            : view.state === "indexMissing" ? { kind: "notice", text: t("pickNode.indexMissing", { index: String(index ?? "") }) } : null;
  return <section className={`workflow-node pick-node${selected ? " is-selected" : ""}`} aria-label={t("pickNode.title")} data-testid="pick-node" data-state={view.state} data-upstream={upstream?.state ?? "none"}>
    <header>{t("pickNode.title")}<small>{t("pickNode.lane")}</small></header>
    <div className="node-sockets"><NodeSocket id="images-in" media="images" label={t("pickNode.socketImages")} /></div>
    <SplitNodeStatus testId="pick-node-status" text={running ? t("pickNode.upstreamRunning") : null} />
    <SplitNodeStatus testId="pick-node-promoting" text={promoting ? t("pickNode.promoting") : null} />
    {note ? <small className={note.kind === "notice" ? "split-node__notice" : "video-node__hint"} data-testid={note.kind === "notice" ? "pick-node-notice" : "pick-node-hint"}>{note.text}</small> : null}
    {view.candidates.length > 0 ? <ul className="split-node__items nodrag nowheel" aria-label={t("pickNode.resultList")} data-testid="pick-node-items">
      {view.candidates.map((candidate) => {
        const isHanded = candidate === handed, isCriterion = !isHanded && candidate === view.criterion && view.file === null;
        const item = items.get(candidate.filename);
        // The result being copied into the library is marked on its own button; the others only wait.
        const busy = promoting && clicked === candidate.index;
        return <li key={candidate.filename}>
          <button type="button" className={`split-node__item${isHanded ? " is-picked" : ""}${isCriterion ? " is-criterion" : ""}${busy ? " is-busy" : ""}`} aria-pressed={isHanded} aria-busy={busy || undefined} disabled={running || promoting}
            title={label(candidate)} data-testid="pick-node-item" data-index={candidate.index} data-filename={candidate.file} onClick={() => void chooseItem(candidate.index, () => choose(id, candidate.index))}>
            <SplitThumb src={item?.thumb ?? item?.url ?? generatedUrlOf(candidate.filename)} transparent={candidate.role !== "base"} />
            {isHanded ? <span className="split-node__check" aria-hidden="true"><CheckIcon size={12} /></span> : null}
            {busy ? <span className="split-node__spinner split-node__item-busy" aria-hidden="true" data-testid="pick-node-item-busy" /> : null}
            <span>{label(candidate)}</span>
          </button>
        </li>;
      })}
    </ul> : null}
    {handed ? <small data-testid="pick-node-summary">{t("pickNode.chosen", { label: label(handed) })}</small> : null}
    {handed && handed.role !== "base" ? <small data-testid="pick-node-alpha">{t("pickNode.alphaNote")}</small> : null}
    {bindAgain && view.criterion ? <div className="video-node__actions">
      <button className="btn nodrag" type="button" data-testid="pick-node-reuse" disabled={running || promoting} onClick={() => void chooseItem(view.criterion!.index, () => choose(id, view.criterion!.index))}>
        {t(view.state === "stale" ? "pickNode.useCriterion" : "pickNode.useCriterionFirst", { label: label(view.criterion) })}</button>
    </div> : null}
    <div className="node-sockets"><NodeSocket id="image-out" media="image" output label={t("pickNode.socketImage")} /></div>
  </section>;
});
