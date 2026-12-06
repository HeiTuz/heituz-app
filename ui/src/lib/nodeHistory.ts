import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { pickIsAvailable, splitOutputOf, splitStateOf, splitStatusOf, type SplitNodeState } from "./splitNode";

export type GraphSnapshotEntry = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  label: string;
  at: number;
};

export const GRAPH_HISTORY_LIMIT = 30;

/**
 * Capture an isolated snapshot (030, wp3 audit blocker #2): structuredClone
 * so history entries never share object references with live store state.
 */
export function makeSnapshot(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  label: string,
): GraphSnapshotEntry {
  return { nodes: structuredClone(nodes) as GraphNode[], edges: structuredClone(edges) as GraphEdge[], label, at: Date.now() };
}

export function pushHistory(
  past: readonly GraphSnapshotEntry[],
  entry: GraphSnapshotEntry,
  limit: number = GRAPH_HISTORY_LIMIT,
): GraphSnapshotEntry[] {
  const next = [...past, entry];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

type HistoryShift = {
  past: GraphSnapshotEntry[];
  restored: GraphSnapshotEntry;
  future: GraphSnapshotEntry[];
};

/** Pop the latest undo entry; the current state is pushed onto future. */
export function popUndo(
  past: readonly GraphSnapshotEntry[],
  current: GraphSnapshotEntry,
  future: readonly GraphSnapshotEntry[],
): HistoryShift | null {
  if (past.length === 0) return null;
  const restored = past[past.length - 1];
  return {
    past: past.slice(0, -1),
    restored,
    future: [...future, current],
  };
}

/** Pop the latest redo entry; the current state is pushed back onto past. */
export function popRedo(
  past: readonly GraphSnapshotEntry[],
  current: GraphSnapshotEntry,
  future: readonly GraphSnapshotEntry[],
): HistoryShift | null {
  if (future.length === 0) return null;
  const restored = future[future.length - 1];
  return {
    past: [...past, current],
    restored,
    future: future.slice(0, -1),
  };
}

const PENDING_FIELDS = [
  "status",
  "pendingRequestId",
  "recoveryRequestId",
  "pendingPhase",
  "pendingStartedAt",
  "partialImageUrl",
  "error",
  "errorInfo",
] as const;

/**
 * The pick a snapshot holds for the result a split node shows now, or undefined when the snapshot is not about that result. It is only taken from a
 * snapshot of the same finished request (same request id, `ready`), and only when the file is one of the live result's: anything else keeps live.
 */
function pickOfSnapshot(live: SplitNodeState, snapshot: GraphNode): SplitNodeState["pick"] | undefined {
  if (live.state !== "ready" || live.requestId === null || snapshot.data.split === undefined) return undefined;
  const earlier = splitStateOf(snapshot.data, live.engine);
  if (earlier.state !== "ready" || earlier.requestId !== live.requestId) return undefined;
  if (earlier.pick === null) return live.pick === null ? undefined : null;
  return pickIsAvailable(live, earlier.pick.filename) ? earlier.pick : undefined;
}

/**
 * Merge a restored snapshot against current state so an undo never demotes a
 * node that is generating right now (030): for nodes currently pending or
 * reconciling, the live pending/recovery fields win over the snapshot.
 * Historical errorInfo on non-pending nodes restores from the snapshot.
 *
 * A split node is also kept as it is when it holds a request or a result: its request id (which is what a request in doubt is looked up by) and its
 * files are paid for and live on the node only, so an undo of some other edit must not take them back to a snapshot that has none.
 * The one thing an undo does take back is which file of that result is picked (`pickOfSnapshot`): it is no evidence of a request, and the
 * pick undo and redo are about.
 */
export function mergeAfterRestore(
  snapshot: { nodes: GraphNode[]; edges: GraphEdge[] },
  currentNodes: readonly GraphNode[],
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const liveById = new Map(currentNodes.map((node) => [node.id, node]));
  const nodes = snapshot.nodes.map((node) => {
    const live = liveById.get(node.id);
    if (!live) return node;
    const busy = live.data.status === "pending" || live.data.status === "reconciling";
    const liveSplit = live.data.split !== undefined ? splitStateOf(live.data) : null;
    const holdsSplit = liveSplit !== null && (liveSplit.requestId !== null || liveSplit.items.length > 0 || liveSplit.state === "doubt" || liveSplit.state === "ready");
    if (!busy && !holdsSplit) return node;
    const data = { ...node.data };
    for (const field of PENDING_FIELDS) {
      (data as Record<string, unknown>)[field] = live.data[field];
    }
    // A split node's request id is on its `split` (never the fields above), and its output goes with it: an undo must not take the id of a request
    // that is open back to the snapshot's, which has none.
    if (live.data.split !== undefined) {
      data.split = live.data.split; data.serverNodeId = live.data.serverNodeId; data.imageUrl = live.data.imageUrl;
      const pick = liveSplit && !busy ? pickOfSnapshot(liveSplit, node) : undefined;
      if (pick !== undefined) {
        const split = { ...liveSplit!, pick };
        const output = splitOutputOf(split);
        data.split = { ...live.data.split, pick } as typeof live.data.split;
        data.serverNodeId = output.serverNodeId; data.imageUrl = output.imageUrl;
        data.status = splitStatusOf(split, output.imageUrl !== null);
      }
    }
    return { ...node, data };
  });
  return { nodes, edges: snapshot.edges };
}
