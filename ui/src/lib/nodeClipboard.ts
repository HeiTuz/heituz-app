import type { GraphEdge, GraphNode, ImageNodeData } from "../store/storeTypes";
import { newClientNodeId, newGraphEdgeId } from "./graph";
import type { GraphCommitReason } from "./nodeStudioGraph";
import { RUNTIME_DATA_FIELDS } from "../../../shared/workflow/runtimeFields";

/** Node data keys dropped when copying, so a paste never carries run state. */
export const PASTE_DROPPED_FIELDS: ReadonlySet<string> = new Set([
  ...RUNTIME_DATA_FIELDS,
  "ledgerHold",
]);

export type ClipboardGraph = { nodes: GraphNode[]; edges: GraphEdge[] };

/** Strips runtime fields and resets run state on a deep copy; never mutates the input. */
export function sanitizeNodeData(data: ImageNodeData): ImageNodeData {
  const cloned = structuredClone(data) as ImageNodeData;
  const scrubbed = Object.fromEntries(
    Object.entries(cloned).filter(([key]) => !PASTE_DROPPED_FIELDS.has(key)),
  ) as ImageNodeData;
  return {
    ...scrubbed,
    serverNodeId: null,
    parentServerNodeId: null,
    imageUrl: null,
    status: "empty",
    pendingRequestId: null,
    pendingPhase: null,
  };
}

const RUNTIME_NODE_KEYS: ReadonlySet<string> = new Set([
  "selected", "dragging", "measured", "width", "height", "positionAbsolute", "parentId",
]);

/** Snapshot of the selected subgraph: only nodes whose selected flag is set, edges fully inside it. */
export function copySelection(graph: {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
}): ClipboardGraph | null {
  const selected = graph.nodes.filter((node) => node.selected === true);
  if (selected.length === 0) return null;
  const ids = new Set(selected.map((node) => node.id));
  const nodes: GraphNode[] = selected.map((node) => {
    const rest = Object.fromEntries(
      Object.entries(node).filter(([key]) => !RUNTIME_NODE_KEYS.has(key)),
    ) as GraphNode;
    return { ...rest, id: node.id, type: node.type, position: { ...node.position }, data: sanitizeNodeData(node.data) };
  });
  const edges = graph.edges
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    .map((edge) => {
      const { selected: _selected, ...rest } = structuredClone(edge);
      return rest as GraphEdge;
    });
  return structuredClone({ nodes, edges }) as ClipboardGraph;
}

/** Maps a clipboard snapshot onto fresh ids/positions; never mutates graph or clip. */
export function buildPaste(
  graph: { nodes: readonly GraphNode[]; edges: readonly GraphEdge[] },
  clip: ClipboardGraph,
  newId: () => string,
  offset: { x: number; y: number },
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const idMap = new Map<string, string>();
  const pasted: GraphNode[] = clip.nodes.map((node) => {
    const id = newId();
    idMap.set(node.id, id);
    const data = structuredClone(node.data) as ImageNodeData;
    data.clientId = id;
    return {
      ...node,
      id,
      data,
      position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
      selected: true,
    } as GraphNode;
  });
  const pastedEdges: GraphEdge[] = clip.edges.map((edge) => {
    const source = idMap.get(edge.source) ?? edge.source;
    const target = idMap.get(edge.target) ?? edge.target;
    return {
      ...structuredClone(edge),
      id: newGraphEdgeId(source, target, edge.sourceHandle, edge.targetHandle),
      source,
      target,
    } as GraphEdge;
  });
  const nodes = [
    ...graph.nodes.map((node) => ({ ...node, selected: false })),
    ...pasted,
  ];
  return { nodes, edges: [...graph.edges, ...pastedEdges] };
}

const PASTE_OFFSET = 40;

/** Small copy/paste buffer: paste reuses the stored clip, each committed paste shifts the next one another 40px. */
export function createNodeClipboard(newId: () => string = newClientNodeId) {
  let clip: ClipboardGraph | null = null;
  let step = 0;
  return {
    copy(graph: { nodes: readonly GraphNode[]; edges: readonly GraphEdge[] }): number {
      const snapshot = copySelection(graph);
      if (!snapshot) return 0;
      clip = snapshot;
      step = 0;
      return snapshot.nodes.length;
    },
    paste(graph: { nodes: readonly GraphNode[]; edges: readonly GraphEdge[] }): {
      nodes: GraphNode[]; edges: GraphEdge[];
    } | null {
      if (!clip) return null;
      const offset = { x: (step + 1) * PASTE_OFFSET, y: (step + 1) * PASTE_OFFSET };
      return buildPaste(graph, clip, newId, offset);
    },
    /** Moves the next paste further only once a paste was committed. */
    markPasted(): void {
      if (clip) step += 1;
    },
    hasContent(): boolean {
      return clip !== null;
    },
  };
}

export const nodeClipboard = createNodeClipboard();

export type PasteOutcome = "pasted" | "busy" | "invalid";

export interface PasteDeps {
  readonly sessionLoading: boolean;
  readonly sessionId: string | null;
  saveRefs(sessionId: string | null, clientId: string, refs: string[]): void;
  clearRefs(sessionId: string | null, clientId: string): void;
  commit(input: { nodes: GraphNode[]; edges: GraphEdge[]; reason: GraphCommitReason }): boolean;
}

/**
 * Commits a pasted graph as one history entry. Reference images live outside the saved graph (per session and node id),
 * so the pasted nodes get theirs stored under their new ids first; nothing here starts a run.
 */
export function commitNodePaste(
  next: { nodes: GraphNode[]; edges: GraphEdge[] },
  pastedIds: readonly string[],
  deps: PasteDeps,
): PasteOutcome {
  if (deps.sessionLoading) return "busy";
  const pasted = new Set(pastedIds);
  const saved: string[] = [];
  for (const node of next.nodes) {
    const refs = node.data.referenceImages;
    if (!pasted.has(node.id) || !refs?.length) continue;
    deps.saveRefs(deps.sessionId, node.id, refs);
    saved.push(node.id);
  }
  if (deps.commit({ ...next, reason: "paste" })) return "pasted";
  for (const id of saved) deps.clearRefs(deps.sessionId, id);
  return "invalid";
}
