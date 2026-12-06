import { NodeRunBar } from "./NodeRunBar";
import { NodeSelectionToolbox } from "./NodeSelectionToolbox";
import { NodeSelectionToggle } from "./NodeSelectionToggle";
import type { ReactNode } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n";
import { recordRecentCommandType, useRecentCommandTypes } from "../../lib/nodeRecentCommands";
import { Modal } from "../ui";
import type { useNodeStudioController } from "./useNodeStudioController";
import { NodeBranchDialog } from "./NodeBranchDialog";
import { NodeCommandPalette } from "./NodeCommandPalette";
import { FormGraphBanner } from "./FormGraphBanner";
import { NodeStudioSidebar } from "./NodeStudioSidebar";
import { NodeTemplatePicker } from "./NodeTemplatePicker";
import { TemplateSetupPanel } from "./TemplateSetupPanel";
import { useAppStore } from "../../store/useAppStore";
import { NodeOutputReview } from "./NodeOutputReview";
import { currentConfirm, subscribeConfirm } from "../../lib/confirmQueue";
import { NodeDeleteUndoToast } from "./NodeDeleteUndoToast";
import { IS_DEV_UI } from "../../lib/devMode";
import { nodeDisplayName } from "../../lib/nodeDisplayName";
import { nodeWordsOf, workflowText } from "../../i18n/uiWorkflow";

type StudioController = ReturnType<typeof useNodeStudioController>;

export interface NodeStudioOverlaysProps {
  studio: StudioController;
  graphEmpty: boolean;
  disabled: boolean;
  /** Inserts one node of this command kind; false when the graph commit is rejected. */
  onAddCommand(type: string): boolean;
}

/** A node dialog on the shared Modal: it names itself by its own heading and sits in the top layer (one Escape closes only the top layer). */
function DialogFrame({ children, onClose, labelledBy, purpose }: { children: ReactNode; onClose(): void; labelledBy: string; purpose: "form" | "info" }) {
  return <Modal open onClose={() => onClose()} labelledBy={labelledBy} size="xl" padding={0} purpose={purpose} className="node-studio-dialog">{children}</Modal>;
}

/** The node whose output the panel reviews, by the name the plan and the heading use (the id only in a development build). */
function ReviewTarget({ id, sessionId }: { id: string; sessionId: string | null }) {
  const { t, locale } = useI18n();
  const name = useAppStore((state) => nodeDisplayName({ nodes: state.graphNodes, edges: state.graphEdges }, id, nodeWordsOf(state.locale)));
  const [target, setTarget] = useState({ id, sessionId, changed: false });
  if (target.id !== id || target.sessionId !== sessionId) setTarget({ id, sessionId, changed: true });
  const text = IS_DEV_UI ? (target.changed ? t("nodeOutputReview.targetChanged", { name, id }) : t("nodeOutputReview.target", { name, id }))
    : workflowText(locale, target.changed ? "reviewTargetChanged" : "reviewTarget", { name });
  return <p role="status" aria-live="polite" aria-atomic="true" style={{ overflowWrap: "anywhere" }}>{text}</p>;
}

export function NodeStudioOverlays({ studio, graphEmpty, disabled, onAddCommand }: NodeStudioOverlaysProps) {
  const { t, locale } = useI18n();
  const recentCommandTypes = useRecentCommandTypes();
  const activeSessionId = useAppStore((state) => state.activeSessionId);
  const reviewNode = useAppStore((state) => {
    const hasOutputs = (node: typeof state.graphNodes[number]) => node.type === "imageNode" &&
      (Boolean(node.data.batchCells?.length || node.data.batchImages?.length || node.data.imageUrl) || node.data.status === "error");
    return state.graphNodes.find(node => node.selected && hasOutputs(node))
      ?? state.graphNodes.find(hasOutputs);
  });
  const confirmOpen = useSyncExternalStore(subscribeConfirm, currentConfirm, () => null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const showToast = useAppStore((state) => state.showToast);
  // A command id from the sidebar library: the recent list is only credited when the node actually landed.
  const [added, setAdded] = useState("");
  // "Node added" is the newest word on the status line until the studio says something else or another workflow opens.
  useEffect(() => setAdded(""), [studio.status, activeSessionId]);
  const addCommand = (type: string): boolean => {
    if (!onAddCommand(type)) { showToast(t("nodeStudio.insertFailed"), true); return false; }
    recordRecentCommandType(type);
    // The status line is a live region: the same words twice in a row would not be read again, so the second one carries a zero-width mark.
    const message = workflowText(locale, "nodeAdded");
    setAdded((current) => (current === message ? `${message}\u200b` : message));
    return true;
  };
  return <>
    <NodeRunBar disabled={disabled || graphEmpty} />
    {reviewNode && !confirmOpen ? createPortal(<aside className={`node-output-review-panel${reviewOpen ? " is-open" : ""}`} aria-label={t("nodeOutputReview.title")}>
      <button type="button" className="node-output-review-panel__toggle" aria-expanded={reviewOpen} onClick={() => setReviewOpen(open => !open)}>
        {t("nodeOutputReview.title")}
      </button>
      <ReviewTarget id={reviewNode.id} sessionId={activeSessionId} />
      <div hidden={!reviewOpen}>
        <NodeOutputReview id={reviewNode.id} data={reviewNode.data} />
      </div>
    </aside>, document.body) : null}
    <NodeDeleteUndoToast />
    <NodeSelectionToolbox onBranch={studio.openBranch} canBranch={Boolean(studio.selectedSource)} />
    <NodeSelectionToggle />
    <FormGraphBanner quiet={studio.bannerQuiet} onQuietEnd={studio.endBannerQuiet} />
    {studio.setupSessionId !== null && studio.setupSessionId === activeSessionId ? <TemplateSetupPanel onClose={studio.closeSetup} /> : null}
    <NodeStudioSidebar studio={studio} graphEmpty={graphEmpty} disabled={disabled} onAddCommand={addCommand} />
    <NodeCommandPalette open={Boolean(studio.palette)} anchor={studio.palette?.anchor ?? { clientX: 0, clientY: 0 }} sourcePort={studio.palette?.sourcePort} commands={studio.commands} recentCommandTypes={recentCommandTypes} onInsert={studio.insertCommand} onClose={studio.closePalette} />
    {studio.templateOpen ? <DialogFrame labelledBy="node-template-picker-title" purpose="info" onClose={studio.closeOverlays}><NodeTemplatePicker templates={studio.templates} loading={studio.templateLoading} error={studio.templateError} importError={studio.importError} onCopy={studio.copyTemplate} onRetry={studio.openTemplates} onRename={studio.renameTemplate} onDelete={studio.removeTemplate} onExport={studio.exportTemplate} onImport={studio.importTemplate} onSaveCurrent={studio.saveTemplate} saveDisabled={disabled || graphEmpty} onClose={studio.closeOverlays} /></DialogFrame> : null}
    {studio.branchOpen && studio.selectedSource ? <DialogFrame labelledBy="node-branch-dialog-title" purpose="form" onClose={studio.closeOverlays}><NodeBranchDialog sourceLabel={studio.selectedSource.data.prompt || studio.selectedSource.id} onApply={studio.applyBranch} onClose={studio.closeOverlays} /></DialogFrame> : null}
    <div className="node-studio-status" role="status" aria-live="polite" aria-atomic="true">{added || studio.status}</div>
  </>;
}
