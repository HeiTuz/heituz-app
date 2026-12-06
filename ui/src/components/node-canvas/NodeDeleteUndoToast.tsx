import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { GraphEdge, GraphHistoryEntry, GraphNode } from "../../store/storeTypes";
import { useToast } from "../ui";

interface Deleted {
  readonly at: number;
  readonly count: number;
  readonly canceled: boolean;
  readonly sessionId: string | null;
  readonly historyEntry: GraphHistoryEntry;
  readonly graphNodes: readonly GraphNode[];
  readonly graphEdges: readonly GraphEdge[];
}

/**
 * Every way of deleting nodes (toolbox, keyboard, a node's own button) records a "delete-node(s)" history entry, so that entry is
 * what this listens for. The action remains available only while that deletion is still the latest unchanged graph state.
 */
function useDeletedNotice() {
  const [deleted, setDeleted] = useState<Deleted | null>(null);
  const deletedRef = useRef<Deleted | null>(null);
  useEffect(() => useAppStore.subscribe((state, previous) => {
    if (state.activeSessionId !== previous.activeSessionId) {
      deletedRef.current = null;
      setDeleted(null);
      return;
    }
    const current = deletedRef.current;
    if (current && (state.graphHistoryPast.at(-1) !== current.historyEntry
      || state.graphNodes !== current.graphNodes || state.graphEdges !== current.graphEdges)) {
      deletedRef.current = null;
      setDeleted(null);
    }
    const removed = previous.graphNodes.length - state.graphNodes.length;
    const entry = state.graphHistoryPast.at(-1);
    if (removed <= 0 || state.graphHistoryPast !== previous.graphHistoryPast || !entry?.label.startsWith("delete-node")) return;
    const left = new Set(state.graphNodes.map((node) => node.id));
    const canceled = previous.graphNodes.some((node) => !left.has(node.id) && node.data.pendingRequestId);
    const next = {
      at: Date.now(), count: removed, canceled, sessionId: state.activeSessionId,
      historyEntry: entry, graphNodes: state.graphNodes, graphEdges: state.graphEdges,
    };
    deletedRef.current = next;
    setDeleted(next);
  }), []);
  const takeDeleted = () => {
    const expected = deletedRef.current;
    deletedRef.current = null;
    setDeleted(null);
    return expected;
  };
  return { deleted, takeDeleted };
}

/**
 * The notice after a node delete, as a toast with its one button (it stays as long as every toast with a button does, and is closed the moment
 * the deletion is no longer the latest unchanged graph state: the button then has nothing left to undo).
 */
export function NodeDeleteUndoToast() {
  const { t } = useI18n();
  const toast = useToast();
  const { deleted, takeDeleted } = useDeletedNotice();
  const undo = useRef<() => void>(() => {});
  undo.current = () => {
    const expected = takeDeleted();
    const state = useAppStore.getState();
    if (!expected || state.activeSessionId !== expected.sessionId
      || state.graphHistoryPast.at(-1) !== expected.historyEntry
      || state.graphNodes !== expected.graphNodes || state.graphEdges !== expected.graphEdges) return;
    if (state.undoGraph()) state.showToast(t("graph.undone"));
  };
  useEffect(() => {
    if (!deleted) return;
    const close = toast({
      id: "node-delete-undo",
      message: t(deleted.canceled ? "graph.deletedCanceled" : "graph.deleted", { count: deleted.count }),
      cta: { label: t("gallery.undo"), onClick: () => undo.current() },
    });
    return close;
  }, [deleted, toast, t]);
  return null;
}
