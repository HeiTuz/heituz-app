import type { Workflow, WorkflowEdge } from "../../shared/index.js";
import { mpwEnabledOf } from "./request/promptChain.js";

/** Edges the user drew into a prompt writer's `refs` port, in port order. */
export function mpwRefEdges(workflow: Workflow, mpwNodeId: string): WorkflowEdge[] {
  return workflow.edges.filter((edge) => edge.to.node === mpwNodeId && edge.to.port === "refs").sort((a, b) => a.index - b.index);
}

/** The generation nodes whose images a prompt writer is explicitly shown; null when nothing is wired into its `refs`. */
export function explicitRefParents(workflow: Workflow, mpwNodeId: string): string[] | null {
  const edges = mpwRefEdges(workflow, mpwNodeId);
  if (edges.length === 0) return null;
  const types = new Map(workflow.nodes.map((node) => [node.id, node.type] as const));
  const parents: string[] = [];
  for (const edge of edges) {
    if (types.get(edge.from.node) === "image.generate" && !parents.includes(edge.from.node)) parents.push(edge.from.node);
  }
  return parents;
}

/**
 * The generation nodes that the prompt writers in front of `nodeId` are explicitly shown, so they are made before it. A writer
 * that is switched off shows nothing (the run bypasses it, as `mpwSelectionOf` says), so what is wired into its `refs` is no
 * dependency; the walk goes on through it to the writers before it, which pass the text on all the same.
 */
export function promptWriterRefParents(workflow: Workflow, nodeId: string): string[] {
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node] as const));
  const types = new Map(workflow.nodes.map((node) => [node.id, node.type] as const));
  const parents: string[] = [];
  const seen = new Set<string>([nodeId]);
  let current = workflow.edges.find((edge) => edge.to.node === nodeId && edge.to.port === "prompt");
  while (current && !seen.has(current.from.node) && types.get(current.from.node) === "mpw.enhance") {
    const writer = current.from.node;
    seen.add(writer);
    if (mpwEnabledOf(nodes.get(writer)!)) for (const parent of explicitRefParents(workflow, writer) ?? []) if (!parents.includes(parent)) parents.push(parent);
    current = workflow.edges.find((edge) => edge.to.node === writer && edge.to.port === "prompt");
  }
  return parents;
}
