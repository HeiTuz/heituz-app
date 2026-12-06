import {
  GRAPH_SAVE_ERRORS,
  checkDataShape,
  checkEdgeFields,
  checkNodeId,
  serializeGraphData,
  type GraphRejection,
  type GraphRejectionDetails,
  type GraphSaveErrorCode,
} from "../shared/graph/payload.js";
import { assignInputPorts, resolveImageInputs, type AssignedPort, type CanvasEdgeShape } from "../shared/workflow/edgePorts.js";

/** A graph save that is refused. Carries the HTTP status and the field that tripped it. */
export type GraphSaveError = Error & {
  code: GraphSaveErrorCode;
  status: number;
  details: GraphRejectionDetails;
};

export function graphSaveError(rejection: GraphRejection): GraphSaveError {
  const err = new Error(rejection.message) as GraphSaveError;
  err.code = rejection.code;
  err.status = GRAPH_SAVE_ERRORS[rejection.code];
  err.details = rejection.details;
  return err;
}

export interface NodeInput {
  id?: unknown;
  x?: unknown;
  y?: unknown;
  data?: unknown;
  position?: { x?: unknown; y?: unknown };
  [k: string]: unknown;
}
export interface EdgeInput {
  id?: unknown;
  source?: unknown;
  target?: unknown;
  data?: unknown;
  [k: string]: unknown;
}

export interface NodeRowInput { id: string; x: number; y: number; dataJson: string }
export interface EdgeRowInput { id: string; source: string; target: string; dataJson: string }

export interface NormalizedGraph {
  nodes: NodeRowInput[];
  edges: EdgeRowInput[];
  /** Edges that point at a node that is not in this save (for example one deleted a moment ago). */
  droppedEdges: number;
}

function plainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

function coordinate(value: unknown): number {
  const number = Number(value as number);
  return Number.isFinite(number) ? number : 0;
}

function toError(rejection: GraphRejection | null): void {
  if (rejection) throw graphSaveError(rejection);
}

type ParentLink = { parentServerNodeId: string | null; extraParentServerNodeIds: string[] };

function parentLinks(
  canvasNodes: ReadonlyArray<{ id: string; data: Record<string, unknown> }>,
  canvasEdges: readonly CanvasEdgeShape[],
  ports: ReadonlyMap<string, AssignedPort>,
): Map<string, ParentLink> {
  const dataById = new Map(canvasNodes.map((node) => [node.id, node.data] as const));
  const serverIdOf = (edge: CanvasEdgeShape | null): string | null => {
    const serverNodeId = edge ? dataById.get(edge.source)?.serverNodeId : undefined;
    return typeof serverNodeId === "string" ? serverNodeId : null;
  };
  const links = new Map<string, ParentLink>();
  for (const [target, resolved] of resolveImageInputs(canvasNodes, canvasEdges, ports)) {
    const parentServerNodeId = serverIdOf(resolved.sourceEdge);
    // A reference that has not been generated yet (no serverNodeId) or repeats the parent adds nothing.
    const seen = new Set<string>([parentServerNodeId ?? ""]);
    const extraParentServerNodeIds: string[] = [];
    for (const edge of resolved.refEdges) {
      const serverId = serverIdOf(edge);
      if (!serverId || seen.has(serverId)) continue;
      seen.add(serverId);
      extraParentServerNodeIds.push(serverId);
    }
    links.set(target, { parentServerNodeId, extraParentServerNodeIds });
  }
  return links;
}

function canvasEdgeOf(edge: EdgeInput): CanvasEdgeShape {
  const data = plainObject(edge.data);
  return {
    id: String(edge.id), source: String(edge.source), target: String(edge.target),
    targetHandle: typeof data.targetHandle === "string" ? data.targetHandle : null,
    sourceHandle: typeof data.sourceHandle === "string" ? data.sourceHandle : null,
    toPort: data.toPort, toIndex: data.toIndex,
  };
}

function dataJsonOf(kind: "node" | "edge", id: string, data: Record<string, unknown>): string {
  const serialized = serializeGraphData(kind, id, data);
  if ("rejection" in serialized) throw graphSaveError(serialized.rejection);
  return serialized.json;
}

/**
 * Validates a graph save and turns it into rows. Nothing is trimmed or replaced:
 * an id that is too long, data that is too large or cannot be serialized, or a node
 * without an id rejects the whole save (see shared/graph/payload.ts). The only thing
 * dropped is an edge to a node that is not part of the save, and it is counted.
 *
 * Image edges get explicit target ports (`toPort` / `toIndex` in the edge data), and a
 * node's `parentServerNodeId` / `extraParentServerNodeIds` follow those ports, not the
 * order of the edges array.
 */
export function normalizeGraphPayload(nodes: NodeInput[], edges: EdgeInput[]): NormalizedGraph {
  const canvasNodes: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (const node of nodes) {
    toError(checkNodeId(node?.id));
    toError(checkDataShape("node", String(node.id), node.data));
    canvasNodes.push({ id: String(node.id), data: plainObject(node.data) });
  }
  const known = new Set(canvasNodes.map((node) => node.id));
  const kept: EdgeInput[] = [];
  for (const edge of edges) {
    toError(checkEdgeFields({ id: edge?.id, source: edge?.source, target: edge?.target }));
    toError(checkDataShape("edge", String(edge.id), edge.data));
    if (known.has(String(edge.source)) && known.has(String(edge.target))) kept.push(edge);
  }

  const canvasEdges = kept.map(canvasEdgeOf);
  const ports = assignInputPorts(canvasNodes, canvasEdges);
  const links = parentLinks(canvasNodes, canvasEdges, ports);
  const nodeRows = nodes.map((node, i): NodeRowInput => {
    const { id, data } = canvasNodes[i]!;
    const link = links.get(id) ?? { parentServerNodeId: null, extraParentServerNodeIds: [] };
    const pos = (node.position ?? {}) as { x?: unknown; y?: unknown };
    return {
      id, x: coordinate(node.x ?? pos.x ?? 0), y: coordinate(node.y ?? pos.y ?? 0),
      dataJson: dataJsonOf("node", id, { ...data, ...link }),
    };
  });
  const edgeRows = kept.map((edge): EdgeRowInput => {
    const id = String(edge.id);
    const port = ports.get(id);
    const data = { ...plainObject(edge.data), ...(port ? { toPort: port.port, toIndex: port.index } : {}) };
    return { id, source: String(edge.source), target: String(edge.target), dataJson: dataJsonOf("edge", id, data) };
  });
  return { nodes: nodeRows, edges: edgeRows, droppedEdges: edges.length - kept.length };
}
