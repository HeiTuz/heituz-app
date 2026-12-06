import { useCallback } from "react";
import { useAppStore, type ImageNodeData } from "../../store/useAppStore";
import { isVideoUrl } from "../../lib/videoMedia";
import { hasUpstreamNodes } from "../../lib/nodeRunPlan";
import type { HoldRowSubject } from "../hold/HoldRow";
import { deleteNodesConfirmed } from "./deleteNodesConfirmed";
import type { NodeMenuActions, NodeMenuFlags } from "./imageNodeMenu";
import { useNodeRunActions } from "./useNodeRunActions";

/** What the held node's row does: look the result up again, generate anew, or let the hold go. */
export interface NodeHoldRow {
  readonly subject: HoldRowSubject;
  readonly onRecheck: () => void;
  readonly onGenerateAnew: () => void;
  readonly onDismiss: (attemptId: string) => void;
}

/**
 * Everything the node's footer does and knows, apart from how it is drawn: the actions of its two menus, the flags that say which of them
 * apply, the node's own run buttons (each asks the app's dialog first, see useNodeRunActions) and the row of a node held by the ledger.
 */
export function useImageNodeFooter(id: string, d: ImageNodeData) {
  const inheritedProvider = useAppStore((s) => s.provider);
  const store = useAppStore.getState;
  const canRunUpstream = useAppStore((s) => hasUpstreamNodes(s.graphNodes, s.graphEdges, id));
  const planRunning = useAppStore((s) => s.nodeRunPlan !== null);
  const { onGenerate, onRegenerateInPlace, onNewVariation } = useNodeRunActions(id);
  const hold = d.ledgerHold ?? null;
  const busy = d.status === "pending" || d.status === "reconciling";

  const actions: NodeMenuActions = {
    addChild: useCallback(() => { if (d.status === "ready") store().addChildNode(id); }, [id, d.status, store]),
    newVariation: onNewVariation,
    duplicateBranch: useCallback(() => store().duplicateBranchRoot(id), [id, store]),
    animate: useCallback(() => {
      if (d.status !== "ready" || !d.imageUrl || isVideoUrl(d.imageUrl)) return;
      void store().animateImage(d.imageUrl.replace(/^\/generated\//, ""), d.prompt);
    }, [d.status, d.imageUrl, d.prompt, store]),
    runUpstream: useCallback(() => void store().runNodePlan(id, "upstream"), [id, store]),
    runDirty: useCallback(() => void store().runNodePlan(id, "dirty"), [id, store]),
    remove: useCallback(() => void deleteNodesConfirmed([id]), [id]),
  };
  const flags: NodeMenuFlags = { ready: d.status === "ready", video: isVideoUrl(d.imageUrl), busy, held: hold !== null, canRunUpstream, planRunning };
  const holdRow: NodeHoldRow | null = hold ? {
    subject: { attemptId: hold.attemptId, state: hold.state, reconcilable: hold.reconcilable, checking: hold.checking === true,
      reasonCode: hold.reasonCode, prompt: d.prompt, provider: d.provider ?? inheritedProvider, model: d.model ?? "", createdAt: null,
      ...(hold.billing ? { billing: hold.billing } : {}) },
    onRecheck: () => void store().reconcileNodeHold(id),
    onGenerateAnew: () => void store().generateNodeAnew(id),
    onDismiss: (attemptId: string) => void store().dismissHolds([attemptId], "node"),
  } : null;
  const errorAction = !hold && d.status === "error" && d.errorInfo?.code !== "JOB_TRACKING_TIMEOUT" ? d.errorInfo?.action ?? "retry" : null;
  return { actions, flags, holdRow, errorAction, onGenerate, onRegenerateInPlace };
}
