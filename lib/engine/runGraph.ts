import type { Workflow } from "../../shared/index.js";
import { promptWriterRefParents } from "./mpwRefEdges.js";

/**
 * The dependency structure of a run, from the saved workflow. A step is an `image.generate` node; it
 * depends on another such node when an image edge (port `source` or `refs`) leads from that node into it.
 * An image wired into the `refs` of a prompt writer in front of the node counts the same way.
 * Text, MPW and element nodes are inputs the app already resolved into the node's request; they are not steps.
 */

const IMAGE_PORTS: ReadonlySet<string> = new Set(["source", "refs"]);

function typeById(workflow: Workflow): Map<string, string> {
  return new Map(workflow.nodes.map((node) => [node.id, node.type] as const));
}

/** The generation nodes that feed `nodeId` directly over an image edge, in edge order. */
export function imageParents(workflow: Workflow, nodeId: string): string[] {
  const types = typeById(workflow);
  const parents: string[] = [];
  for (const edge of workflow.edges) {
    if (edge.to.node !== nodeId || !IMAGE_PORTS.has(edge.to.port) || types.get(edge.from.node) !== "image.generate") continue;
    if (!parents.includes(edge.from.node)) parents.push(edge.from.node);
  }
  for (const parent of promptWriterRefParents(workflow, nodeId)) if (!parents.includes(parent)) parents.push(parent);
  return parents;
}

/** Every generation node `target` depends on, directly or not (the target itself excluded). Sorted, so the result is deterministic. */
export function imageAncestors(workflow: Workflow, target: string): string[] {
  const seen = new Set<string>();
  const queue = [target];
  while (queue.length) {
    const current = queue.pop()!;
    for (const parent of imageParents(workflow, current)) {
      if (parent === target || seen.has(parent)) continue;
      seen.add(parent);
      queue.push(parent);
    }
  }
  return [...seen].sort();
}

/**
 * The nodes in an order where each comes after every node it depends on (Kahn's algorithm). Among the nodes
 * that are ready at the same time the smaller id goes first, so the same graph always gives the same order.
 * A node that depends on one outside `nodes` simply has no dependency on it (that node is not a step).
 */
export function dependencyOrder(workflow: Workflow, nodes: ReadonlySet<string>): string[] {
  const parents = new Map<string, string[]>();
  for (const id of nodes) parents.set(id, imageParents(workflow, id).filter((parent) => nodes.has(parent)));
  const placed = new Set<string>();
  const order: string[] = [];
  while (order.length < nodes.size) {
    const ready = [...nodes].filter((id) => !placed.has(id) && parents.get(id)!.every((parent) => placed.has(parent))).sort();
    if (ready.length === 0) throw new Error("The workflow has a dependency cycle");
    const next = ready[0]!;
    placed.add(next);
    order.push(next);
  }
  return order;
}
