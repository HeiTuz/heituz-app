import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { commitNodePaste, type PasteOutcome } from "./nodeClipboard";
import { useAppStore } from "../store/useAppStore";
import { clearNodeRefs, saveNodeRefs } from "./nodeRefStorage";
import { commitGraphSnapshot } from "./nodeStudioGraph";

export function pasteIntoGraph(next: { nodes: GraphNode[]; edges: GraphEdge[] }, pastedIds: readonly string[]): PasteOutcome {
  const state = useAppStore.getState();
  return commitNodePaste(next, pastedIds, {
    sessionLoading: state.sessionLoading,
    sessionId: state.activeSessionId,
    saveRefs: saveNodeRefs,
    clearRefs: clearNodeRefs,
    commit: commitGraphSnapshot,
  });
}
