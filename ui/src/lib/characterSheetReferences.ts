import type { GraphNode, GraphEdge } from "../store/storeTypes";
import { referencePathsOf } from "../../../shared/workflow/referencePaths";

/** The optional outfit changes the prompt only when a loaded reference actually feeds the form's image node. */
export function characterSheetHasOutfitReference(formId: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): boolean {
  const targets = new Set(edges.filter(edge => edge.source === formId && edge.targetHandle === "prompt-in").map(edge => edge.target));
  return edges.some(edge => {
    if (!targets.has(edge.target) || edge.targetHandle !== "img2") return false;
    const node = nodes.find(candidate => candidate.id === edge.source);
    if (!node || node.type !== "elementReferenceNode") return false;
    const data = node.data;
    return Reflect.get(data, "missing") !== true && Boolean(referencePathsOf(Reflect.get(data, "referencePaths"))
      || (Reflect.get(data, "elementId") && Reflect.get(data, "refCount") > 0));
  });
}
