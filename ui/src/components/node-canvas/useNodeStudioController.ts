import { useCallback, useMemo, useState, type RefObject } from "react";
import { useReactFlow } from "@xyflow/react";
import { nodeStudioCommandsFor } from "../../lib/nodeStudioCatalog";
import type { CompatibilityResult } from "../../lib/nodeCompatibility";
import { useNodeCanvasShortcuts } from "./useNodeCanvasShortcuts";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import type { NodeTemplateSummary } from "./NodeTemplatePicker";
import { useNodeBranchController } from "./useNodeBranchController";
import { useNodeConnectionController } from "./useNodeConnectionController";
import { useNodeElementController } from "./useNodeElementController";
import { useNodeTemplateMutations, useNodeTemplateState } from "./useNodeTemplateController";

type CompatibilityReason = NonNullable<CompatibilityResult["reason"]> | "UNKNOWN_PORT";

const COMPATIBILITY_REASON_KEYS: Record<CompatibilityReason, string> = {
  SAME_DIRECTION: "nodeStudio.compatibility.sameDirection",
  TYPE_MISMATCH: "nodeStudio.compatibility.typeMismatch",
  CARDINALITY: "nodeStudio.compatibility.cardinality",
  SELF_EDGE: "nodeStudio.compatibility.selfEdge",
  DUPLICATE_EDGE: "nodeStudio.compatibility.duplicateEdge",
  CYCLE: "nodeStudio.compatibility.cycle",
  STYLING_VIDEO: "nodeStudio.compatibility.stylingVideo",
  UNKNOWN_PORT: "nodeStudio.compatibility.unknownPort",
};

export function useNodeStudioController(wrapperRef: RefObject<HTMLElement | null>) {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes); const edges = useAppStore((state) => state.graphEdges);
  const sessions = useAppStore((state) => state.sessions); const activeSessionId = useAppStore((state) => state.activeSessionId);
  const switchSession = useAppStore((state) => state.switchSession); const connectNodes = useAppStore((state) => state.connectNodes);
  const showToast = useAppStore((state) => state.showToast); const { fitView, screenToFlowPosition } = useReactFlow();
  const [status, setStatus] = useState("");
  // A notice about one session (a template opened into it) is not shown once the user is in another one.
  const [statusSession, setStatusSession] = useState<string | null>(null);
  const announce = useCallback((message: string) => { setStatus(message); setStatusSession(useAppStore.getState().activeSessionId); }, []);
  const restoreFocus = useCallback(() => requestAnimationFrame(() => wrapperRef.current?.focus()), [wrapperRef]);
  const surfaceReason = useCallback((reason: CompatibilityReason) => {
    const message = t(COMPATIBILITY_REASON_KEYS[reason]); setStatus(message); showToast(message, true); setStatusSession(null);
  }, [showToast, t]);
  const shared = { nodes, edges, fitView, restoreFocus, showToast, announce };
  const template = useNodeTemplateState(shared); const templateMutations = useNodeTemplateMutations(shared, template.setters);
  const connection = useNodeConnectionController({ nodes, edges, connectNodes, screenToFlowPosition, surfaceReason, restoreFocus });
  const branch = useNodeBranchController(shared);
  const element = useNodeElementController({ nodes, edges, wrapperRef, screenToFlowPosition, showToast });
  const recent = useMemo(() => sessions.filter((item) => item.id !== activeSessionId && item.nodeCount > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null, [activeSessionId, sessions]);
  const { setPalette } = connection; const { setTemplateOpen } = template; const { setBranchOpen } = branch;
  const closeOverlays = useCallback(() => {
    setPalette(null); setTemplateOpen(false); setBranchOpen(false); restoreFocus();
  }, [restoreFocus, setBranchOpen, setPalette, setTemplateOpen]);
  const onKeyDown = useNodeCanvasShortcuts({ wrapper: wrapperRef, graphEmpty: nodes.length === 0,
    overlayOpen: Boolean(connection.palette || template.templateOpen || branch.branchOpen), closeOverlays,
    openPalette: (anchor) => connection.setPalette({ anchor }) });
  const resumeRecent = useCallback(async () => {
    if (!recent) return;
    try { await switchSession(recent.id); } catch { showToast(t("nodeStudio.empty.resumeError"), true); }
  }, [recent, showToast, switchSession, t]);
  return { commands: nodeStudioCommandsFor(), ...connection, ...branch, ...element, ...template, status: statusSession === null || statusSession === activeSessionId ? status : "",
    hasRecentGraph: Boolean(recent), onKeyDown, resumeRecent, closeOverlays, closePalette: closeOverlays,
    openTemplates: () => void template.openTemplates(), saveTemplate: () => void templateMutations.saveTemplate(),
    copyTemplate: template.copyTemplate, renameTemplate: (item: NodeTemplateSummary) => void templateMutations.renameTemplate(item),
    removeTemplate: (item: NodeTemplateSummary) => void templateMutations.removeTemplate(item),
    exportTemplate: (item: NodeTemplateSummary) => void templateMutations.exportTemplate(item),
    importTemplate: (file: File) => void templateMutations.importTemplate(file),
    openBranch: () => branch.setBranchOpen(true) };
}
