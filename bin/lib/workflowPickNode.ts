import { canvasGraphToWorkflow } from "../../shared/workflow/fromCanvas.js";
import { isPickCanvasNode, pickIndexOf, pickUpstreamOfWorkflow, savedPickOutput, type PickState } from "../../shared/workflow/pickNode.js";
import type { Workflow } from "../../shared/workflow/schema.js";
import type { StoredFile } from "./runOutcome.js";
import type { SessionGraph } from "./workflowGraph.js";

/**
 * The pick node (image.pick) as `heituz graph` and `heituz workflow` read it. Like the split nodes it reads, it is app-only: the image
 * run never plans it, and the CLI never makes a choice for it. What the CLI can do is read what the app left in the saved session: the
 * file the pick hands on (`serverNodeId` + `imageUrl`), and only when that output is exactly the one the shared judgement (`resolvePick`)
 * gives from the pick's criterion, its binding and the upstream result of the same saved session. A pick that is unbound, out of date,
 * copied, rewired or empty has no output here, and what reads it is refused before any paid step (DERIVED_NODE_NOT_RUN) - the CLI never
 * recomputes another file in its place. This module imports the shared contract only, so workflowSplitNode.ts can import it without a cycle.
 */

/** The image files a node hands on (the same set as workflowSplitNode's reading of a split node's file). */
const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;

export type PickOutputFile = { readonly ok: true; readonly file: StoredFile } | { readonly ok: false; readonly reason: PickState | "mismatch" };

/** The file a pick node hands on in this saved session, or why it has none. */
export function pickOutputFile(workflow: Workflow, graph: SessionGraph, pickId: string): PickOutputFile {
  const dataOf = (id: string) => graph.nodes.find((node) => node.id === id)?.data;
  const saved = savedPickOutput(pickUpstreamOfWorkflow(workflow, dataOf, pickId), dataOf(pickId));
  if (saved.ok === false) return { ok: false, reason: saved.reason };
  // The video route and the engine read image files only; a value the app would never write is refused like any other disagreement.
  return IMAGE_FILE.test(saved.filename) ? { ok: true, file: { filename: saved.filename, path: null, url: saved.url } } : { ok: false, reason: "mismatch" };
}

/** The same, for a caller that holds the saved session and no workflow document. */
export function pickOutputFileOfGraph(graph: SessionGraph, pickId: string): PickOutputFile {
  return pickOutputFile(canvasGraphToWorkflow(graph), graph, pickId);
}

/** The pick nodes of a saved session or template as a listing names them: what each is set to, never its files. */
export function pickListing(graph: { readonly nodes: readonly { readonly id: string; readonly type?: string | undefined; readonly data?: Record<string, unknown> | undefined }[] }) {
  const nodes = graph.nodes.filter((node) => isPickCanvasNode(node));
  return {
    pickNodes: nodes.length,
    picks: nodes.map((node) => ({ nodeId: node.id, type: "image.pick" as const, pickIndex: pickIndexOf(node.data), runsInApp: true })),
  };
}
