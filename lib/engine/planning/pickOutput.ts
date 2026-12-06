import { isPickNodeType, pickOutputOf, pickUpstreamOfWorkflow, savedPickOutput, type Workflow } from "../../../shared/index.js";
import type { SessionNode } from "./types.js";

/**
 * The output of a pick node (`image.pick`) as the planner may read it. A pick node is no step of a run: nothing makes its image
 * before a consumer reads it, so the planner reads the saved one, and only when the saved graph is consistent: the output the node
 * carries must be exactly what the shared judgement (`resolvePick`) gives from its criterion, its binding and the upstream split
 * result in the same saved graph. A pick that is unbound, out of date, copied, rewired or has nothing upstream has no output here,
 * and the consumer's request is refused before anything is spent - never filled in with another file.
 */

interface PlanSource {
  readonly workflow: Workflow;
  readonly nodes: readonly SessionNode[];
}

export interface VerifiedPickOutput {
  /** The flat library file the pick hands on. */
  readonly filename: string;
  /** Its `/generated/` URL, as the node's `imageUrl` carries it. */
  readonly url: string;
  /** Its stem: what a consumer's `parentServerNodeId` and `extraParentServerNodeIds` name. */
  readonly stem: string;
}

/** Whether `nodeId` is a pick node of this workflow. */
export function isPickNodeOf(workflow: Workflow, nodeId: string): boolean {
  return workflow.nodes.some((node) => node.id === nodeId && isPickNodeType(node.type));
}

/** The verified output of a pick node, or null when it has none (see the module comment). */
export function verifiedPickOutput(source: PlanSource, nodeId: string): VerifiedPickOutput | null {
  const dataOf = (id: string) => source.nodes.find((node) => node.id === id)?.data;
  const saved = savedPickOutput(pickUpstreamOfWorkflow(source.workflow, dataOf, nodeId), dataOf(nodeId));
  return saved.ok ? { filename: saved.filename, url: saved.url, stem: pickOutputOf(saved.filename).serverNodeId } : null;
}
