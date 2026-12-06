import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { newGraphEdgeId } from "./graph";

/**
 * A disabled MPW node passes its input through unchanged, so removing it keeps the flow: the single upstream prompt edge is
 * re-wired onto every downstream prompt edge. Refs edges die with the node — upstream image dependencies they pulled in
 * disappear too. Refuses (null) when the node is missing or has 2+ prompt-in edges; never mutates the inputs.
 */
export function bypassPromptNode(
  nodes: GraphNode[],
  edges: GraphEdge[],
  id: string,
): { nodes: GraphNode[]; edges: GraphEdge[] } | null {
  if (!nodes.some(node => node.id === id)) return null;
  const incoming = edges.filter(edge => edge.target === id && edge.targetHandle === "prompt-in");
  if (incoming.length > 1) return null;
  const upstream = incoming[0] ?? null;
  const kept = edges.filter(edge => edge.source !== id && edge.target !== id);
  const added: GraphEdge[] = [];
  const seen = new Set<string>();
  for (const out of edges) {
    if (out.source !== id || out.sourceHandle !== "prompt-out" || out.targetHandle !== "prompt-in") continue;
    if (!upstream || seen.has(out.target) || kept.some(edge => edge.source === upstream.source && edge.target === out.target)) continue;
    seen.add(out.target);
    added.push({
      ...out,
      id: newGraphEdgeId(upstream.source, out.target, upstream.sourceHandle, out.targetHandle),
      source: upstream.source,
      target: out.target,
      sourceHandle: upstream.sourceHandle,
    });
  }
  return { nodes: nodes.filter(node => node.id !== id), edges: [...kept, ...added] };
}
