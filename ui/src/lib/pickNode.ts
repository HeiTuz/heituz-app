import { isPickCanvasNode, pickBindingOf, pickIndexOf, pickOutputOf, pickUpstreamOfCanvas, resolvePick, type PickResolution } from "../../../shared/workflow/pickNode";
import type { GraphEdge, GraphNode } from "../store/storeTypes";

/**
 * What a pick node (image.pick) shows and hands on, from the canvas. The judgement itself is shared (shared/workflow/pickNode.ts
 * `resolvePick`): the node's criterion (`pickIndex`), the file it really chose (`pickBinding`) and its split node's result as it is now.
 * The server's planner and the CLI use the same function on the saved graph, so what a pick hands on is the same file everywhere, and
 * is empty everywhere when the result it was chosen from is gone. This module imports the shared contract only (never splitNode.ts or
 * nodeGraph.ts, which import it back), so the derivation can run first in `deriveParentServerNodeIds`.
 */

/** The judgement of one pick node of this canvas. */
export function pickViewOf(nodes: readonly GraphNode[], edges: readonly GraphEdge[], id: string): PickResolution {
  const node = nodes.find((entry) => entry.id === id);
  const data = node?.data as unknown as Record<string, unknown> | undefined;
  const upstream = pickUpstreamOfCanvas(nodes.map((entry) => ({ id: entry.id, type: entry.type, data: entry.data as unknown as Record<string, unknown> })),
    edges.map((edge) => ({ source: edge.source, target: edge.target, sourceHandle: edge.sourceHandle })), id);
  return resolvePick(upstream, pickIndexOf(data), pickBindingOf(data));
}

/**
 * The pick nodes with their output derived: `serverNodeId` and `imageUrl` are the chosen file's stem and URL together when the choice is
 * still the upstream result's, and both null otherwise; the status follows (`pending` while a choice is being made, `ready` with an output,
 * `empty` without). A graph with no pick node comes back as the very same array; a pick node that is already right as the very same node.
 */
export function derivePickOutputs(nodes: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  if (!nodes.some((node) => isPickCanvasNode(node))) return nodes;
  return nodes.map((node) => {
    if (!isPickCanvasNode(node)) return node;
    const { file } = pickViewOf(nodes, edges, node.id);
    const output = file === null ? { serverNodeId: null, imageUrl: null } : pickOutputOf(file);
    const status = node.data.pendingPhase ? "pending" : file === null ? "empty" : "ready";
    if (node.data.serverNodeId === output.serverNodeId && node.data.imageUrl === output.imageUrl && node.data.status === status) return node;
    return { ...node, data: { ...node.data, ...output, status } };
  });
}
