import type { RunPlanView } from "./api-runs";
import { upstreamNodeIds } from "./nodeRunPlan";
import { incomingPromptEdge, isTextSaveNode, promptNodeKind } from "./workflowPrompt";
import { isDirectRunNode } from "./splitNodeKind";
import type { GraphEdge, GraphNode, ImageNodeData } from "../store/storeTypes";
import { VIEW_DATA_FIELDS } from "../../../shared/workflow/runtimeFields";

/**
 * "Changed" marks on the canvas: what a run of only what changed would do, asked of the server as a dry run after the graph is
 * saved. Pure functions here; the requests and the timing are in store/storeDirtyPreview.ts.
 *
 * A mark says a node would run again because something it reads is not what its last result was made from. It is only worn by
 * a node that has a result: a node that never ran has nothing that changed.
 */

export type DirtyMark = "changed" | "unknown";
export type DirtyMarks = Readonly<Record<string, DirtyMark>>;

/** One dry run is asked per leaf. A graph with more leaves than this checks the first ones and leaves the rest "not checked". */
export const MAX_PREVIEW_TARGETS = 6;

/** The node data a dry run can depend on: view-only fields (a save node shown large) are left out, so toggling one asks nothing. */
export function previewNodeData(data: ImageNodeData): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !VIEW_DATA_FIELDS.has(key)));
}

const isGeneration = (node: GraphNode): boolean => node.type !== "elementReferenceNode" && !isTextSaveNode(node) && !isDirectRunNode(node) && node.type !== "imageSaveNode" && promptNodeKind(node) === null;

export const hasResult = (node: GraphNode): boolean => Boolean(node.data.serverNodeId || node.data.imageUrl);

/** Generation nodes that no other generation node reads: asking about them covers the whole graph. Sorted. */
export function previewTargets(nodes: GraphNode[], edges: GraphEdge[]): string[] {
  const generation = nodes.filter(isGeneration);
  const read = new Set(generation.flatMap((node) => upstreamNodeIds(nodes, edges, node.id)));
  return generation.map((node) => node.id).filter((id) => !read.has(id)).sort();
}

/** The prompt nodes (text and MPW) behind a generation node, nearest first. */
function promptChainIds(nodes: GraphNode[], edges: GraphEdge[], generationId: string): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const chain: string[] = [];
  for (let current = generationId; ;) {
    const source = incomingPromptEdge(edges, current)?.source;
    const node = source ? byId.get(source) : undefined;
    if (!source || !node || promptNodeKind(node) === null || chain.includes(source)) return chain;
    chain.push(source);
    current = source;
  }
}

/** Every node a dry run for this target looks at: the target, what it reads, and the prompt nodes in front of each of them. */
export function previewScope(nodes: GraphNode[], edges: GraphEdge[], target: string): string[] {
  const generation = [target, ...upstreamNodeIds(nodes, edges, target)];
  return [...new Set([...generation, ...generation.flatMap((id) => promptChainIds(nodes, edges, id))])];
}

/** Whether a generation node among these has a result. A prompt node keeps none across a reload, so it counts by the node it feeds. */
function scopeHasResult(byId: ReadonlyMap<string, GraphNode>, scope: readonly string[]): boolean {
  return scope.some((id) => { const node = byId.get(id); return node !== undefined && isGeneration(node) && hasResult(node); });
}

/** The nodes the plan would run again that have something to be changed from. */
export function changedNodeIds(plan: RunPlanView, nodes: GraphNode[], scope: readonly string[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const fed = scopeHasResult(byId, scope);
  return plan.steps.filter((step) => step.disposition === "run").map((step) => step.nodeId).filter((id) => {
    const node = byId.get(id);
    return node !== undefined && (isGeneration(node) ? hasResult(node) : fed);
  });
}

/** What one target's dry run said, or that it could not be asked (`plan` null). */
export type TargetVerdict = { readonly scope: readonly string[]; readonly plan: RunPlanView | null };

/**
 * Puts the verdicts of every target together. A node a successful dry run looked at is either changed or checked; one that only
 * failed or skipped dry runs looked at is "unknown". Nodes without a result wear nothing.
 */
export function dirtyMarks(nodes: GraphNode[], verdicts: readonly TargetVerdict[]): DirtyMarks {
  const marks: Record<string, DirtyMark> = {};
  const checked = new Set<string>();
  for (const verdict of verdicts) {
    if (!verdict.plan) continue;
    verdict.scope.forEach((id) => checked.add(id));
    for (const id of changedNodeIds(verdict.plan, nodes, verdict.scope)) marks[id] = "changed";
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const verdict of verdicts) {
    if (verdict.plan) continue;
    const fed = scopeHasResult(byId, verdict.scope);
    for (const id of verdict.scope) {
      const node = byId.get(id);
      if (!node || checked.has(id) || !fed || promptNodeKind(node) === "text" || (isGeneration(node) && !hasResult(node))) continue;
      marks[id] = "unknown";
    }
  }
  return marks;
}
