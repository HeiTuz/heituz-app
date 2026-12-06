import { pickBindingOf, pickIncomingOfCanvas, pickIndexOf, pickUpstreamOfCanvas, resolvePick, isPickCanvasNode } from "../../../shared/workflow/pickNode";
import type { GraphEdge, GraphNode } from "../store/storeTypes";

/** A pick node that can be chosen again on the item it was set to: its id and that item's number in the result. */
export interface StalePick { readonly id: string; readonly index: number }

/**
 * The pick nodes reading the split node `upstreamId` that were chosen on an earlier result of it: a choice the result no longer matches (`stale`), or a number the
 * node was set to and never chosen on this result (`unbound`, e.g. after a copy), whose item the finished result does have. Nothing is listed while the split node is
 * running (the result it lists is the old one) or when it has no result; a pick whose item the result lacks (`indexMissing`) needs the user's own choice, so it is not listed.
 */
export function stalePicksOf(nodes: readonly GraphNode[], edges: readonly GraphEdge[], upstreamId: string): StalePick[] {
  const picks = nodes.filter((node) => isPickCanvasNode(node) && pickIncomingOfCanvas(edges, node.id) === upstreamId);
  if (picks.length === 0) return [];
  const shapes = nodes.map((node) => ({ id: node.id, type: node.type, data: node.data as unknown as Record<string, unknown> }));
  const list: StalePick[] = [];
  for (const pick of picks) {
    const upstream = pickUpstreamOfCanvas(shapes, edges, pick.id);
    if (!upstream || upstream.state !== "ready") continue;
    const data = pick.data as unknown as Record<string, unknown>;
    const view = resolvePick(upstream, pickIndexOf(data), pickBindingOf(data));
    if ((view.state === "stale" || view.state === "unbound") && view.criterion) list.push({ id: pick.id, index: view.criterion.index });
  }
  return list;
}
