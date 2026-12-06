import { isStylingNodeData } from "../shared/workflow/styling.js";

interface GraphLike {
  readonly nodes: readonly { readonly id: string; readonly data?: unknown }[];
  readonly edges: readonly { readonly source: string; readonly target: string; readonly data?: unknown }[];
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/**
 * Whether the prompt of this node comes from a styling (worn-look) text node, straight or through MPW nodes. Its sentences name
 * photo ordinals ("the second reference is the outer"), and a video request carries no slot photos, so billing it would send the
 * ordinals without the photos. Judged on the saved graph, before anything is billed.
 */
export function stylingFeedsVideo(graph: GraphLike | null, nodeId: string): boolean {
  if (!graph) return false;
  const seen = new Set<string>();
  let current = nodeId;
  while (!seen.has(current)) {
    seen.add(current);
    const edge = graph.edges.find((entry) => entry.target === current && record(entry.data).targetHandle === "prompt-in");
    const source = edge ? graph.nodes.find((node) => node.id === edge.source) : undefined;
    if (!source) return false;
    const data = record(source.data);
    if (isStylingNodeData(data)) return true;
    if (data.nodeType !== "mpw") return false;
    current = source.id;
  }
  return false;
}
