import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { GenerationControlsPanel } from "../GenerationControlsPanel";
import { ManagedNodeModel } from "./ManagedNodeModel";
import { NodeImageOptions } from "./NodeImageOptions";
import { isLayersNodeLike, isSegmentNodeLike } from "../../lib/splitNode";
import { isPickCanvasNode } from "../../../../shared/workflow/pickNode";
import { isStylingNodeData } from "../../../../shared/workflow/styling";
import { isDerivedImageNode } from "../../lib/splitNodeKind";
import "../../styles/split-node.css";
import "../../styles/layers-node.css";
import "../../styles/node-inspector.css";
import { Collapsible } from "../ui";

export function NodeInspector() {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes);
  const updatePrompt = useAppStore((state) => state.updateNodePrompt);
  const selected = nodes.filter((node) => node.selected);
  const node = selected.length === 1 ? selected[0] : null;
  const busy = node?.data.status === "pending" || node?.data.status === "reconciling";
  // A layers node has no prompt of its own (its "prompt" is the elements to separate, a setting): the settings it has are shown instead.
  const layers = node !== null && isLayersNodeLike(node);
  // A segment node has no setting at all: only what it does is told.
  const segment = node !== null && isSegmentNodeLike(node);
  // A pick node has no setting either: the result it hands on is chosen on the node.
  const pick = node !== null && isPickCanvasNode(node);
  // The defaults are what a node made next starts with (the lane, model, quality and format of the app, not of a node). They are offered beside the selected node or
  // when none is picked, and left out when the node is one of the three that makes nothing of its own to configure that way: the settings of a layers node are
  // its own, a segment node has none, and a pick node only hands on a result.
  const defaults = node === null || !isDerivedImageNode(node);
  return <div className="node-inspector">
    <section aria-label={t("nodeStudio.inspector.selected")}>
      <h3>{t("nodeStudio.inspector.selected")}</h3>
      {node && layers ? <p>{t("layersNode.inspectorHint")}</p> : node && segment ? <p>{t("segmentNode.inspectorHint")}</p> : node && pick ? <p>{t("pickNode.inspectorHint")}</p> : node ? <>
        <label className="node-inspector__prompt">{t("form.field.prompt")}
          <textarea value={node.data.prompt} disabled={busy} readOnly={isStylingNodeData(node.data)} onChange={(event) => updatePrompt(node.id, event.target.value)} rows={4} />
        </label>
        {node.type === "imageNode" ? <>
          <ManagedNodeModel id={node.id} model={node.data.model} provider={node.data.provider ?? undefined} video={Boolean(node.data.video || node.data.videoContinuity)} disabled={busy} />
          <NodeImageOptions id={node.id} data={node.data} testIds={false} />
        </> : null}
      </> : <p>{selected.length > 1 ? t("nodeStudio.inspector.multiple", { count: selected.length }) : t("nodeStudio.inspector.empty")}</p>}
    </section>
    {defaults ? <section aria-label={t("nodeStudio.inspector.defaults")} data-testid="node-inspector-defaults">
      {/* Folded: what a node made next starts with is read once in a while, while the selected node is what the panel is for. */}
      <Collapsible defaultIsOpen={false} trigger={<span className="node-inspector__defaults-title">{t("nodeStudio.inspector.defaults")}</span>}>
        <p>{t("nodeStudio.inspector.defaultsHint")}</p>
        <GenerationControlsPanel nodeDefaults />
      </Collapsible>
    </section> : null}
  </div>;
}
