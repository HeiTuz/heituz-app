import { derivePickOutputs } from "./pickNode";
import { promptNodeKind } from "./workflowPrompt";
import { resolveImageInputs, type ResolvedImageInputs } from "../../../shared/workflow/edgePorts";
import type { GraphEdge, GraphNode } from "../store/useAppStore";

function isElementReferenceNode(node: GraphNode | undefined): boolean {
  return node?.type === "elementReferenceNode"
    || (node?.data as Record<string, unknown> | undefined)?.nodeType === "element-reference";
}

export function getImageParentEdges(nodes: GraphNode[], edges: GraphEdge[]): GraphEdge[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return edges.filter((edge) => !isElementReferenceNode(byId.get(edge.source)) && !promptNodeKind(byId.get(edge.source) ?? {}) && edge.targetHandle !== "prompt-in");
}

function imageInputsByTarget(nodes: GraphNode[], edges: GraphEdge[]): Map<string, ResolvedImageInputs<GraphEdge>> {
  return resolveImageInputs(nodes.map((node) => ({ id: node.id, type: node.type, data: node.data })), edges);
}

function orderedImageEdges(inputs: ResolvedImageInputs<GraphEdge> | undefined): GraphEdge[] {
  return inputs ? [...(inputs.sourceEdge ? [inputs.sourceEdge] : []), ...inputs.refEdges] : [];
}

/**
 * Image edges into `targetId`, edit source first, then references in order. The role of
 * each edge comes from shared/workflow/edgePorts.ts, the one place that turns the old
 * "first image edge is the source" rule into explicit ports.
 */
export function getIncomingImageEdges(
  nodes: GraphNode[],
  edges: GraphEdge[],
  targetId: string,
): GraphEdge[] {
  return orderedImageEdges(imageInputsByTarget(nodes, edges).get(targetId));
}

/**
 * True when adding source→target would close a directed cycle, i.e. the
 * source is already reachable from the target (010_phase1, W1).
 */
export function wouldCreateCycle(
  edges: readonly { source: string; target: string }[],
  sourceId: string,
  targetId: string,
): boolean {
  if (sourceId === targetId) return true;
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    const list = children.get(edge.source) ?? [];
    list.push(edge.target);
    children.set(edge.source, list);
  }
  const seen = new Set<string>([targetId]);
  const queue = [targetId];
  for (let i = 0; i < queue.length; i++) {
    for (const next of children.get(queue[i]) ?? []) {
      if (next === sourceId) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/** Kahn topological visit — true when some nodes are unreachable (cycle). */
export function graphHasCycle(
  nodes: readonly { id: string }[],
  edges: readonly { source: string; target: string }[],
): boolean {
  const indegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const node of nodes) indegree.set(node.id, 0);
  for (const edge of edges) {
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
    const list = children.get(edge.source) ?? [];
    list.push(edge.target);
    children.set(edge.source, list);
  }
  const queue = nodes.filter((node) => (indegree.get(node.id) ?? 0) === 0).map((node) => node.id);
  let visited = 0;
  for (let i = 0; i < queue.length; i++) {
    visited += 1;
    for (const next of children.get(queue[i]) ?? []) {
      const left = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  return visited < nodes.length;
}

export function deriveParentServerNodeIds(source: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  // A pick node's output comes first: its readers take it as their parent in this same pass. It reads the split nodes' `split` field only,
  // which this pass never changes, so one pass is enough. With no pick node the nodes are the very same array.
  const nodes = derivePickOutputs(source, edges);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const inputs = imageInputsByTarget(nodes, edges);
  return nodes.map((node) => {
    const incoming = orderedImageEdges(inputs.get(node.id));
    const parent = incoming[0] ? byId.get(incoming[0].source) : null;
    const nextParentServerNodeId = parent?.data.serverNodeId ?? null;
    const seen = new Set<string>(nextParentServerNodeId ? [nextParentServerNodeId] : []);
    const nextExtras: string[] = [];
    for (const edge of incoming.slice(1)) {
      const sid = byId.get(edge.source)?.data.serverNodeId;
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      nextExtras.push(sid);
    }
    const prevExtras = node.data.extraParentServerNodeIds ?? [];
    const same = node.data.parentServerNodeId === nextParentServerNodeId
      && prevExtras.length === nextExtras.length
      && prevExtras.every((id, i) => id === nextExtras[i]);
    if (same) return node;
    return {
      ...node,
      data: {
        ...node.data,
        parentServerNodeId: nextParentServerNodeId,
        extraParentServerNodeIds: nextExtras,
      },
    };
  });
}
