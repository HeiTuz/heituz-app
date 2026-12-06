import { composeStylingPrompt, isStylingNodeData, stylingProblems, type StylingProblemCode } from "../../../shared/workflow/styling";
import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { promptChain, promptNodeKind } from "./workflowPrompt";

/** What stops a run of this image node whose prompt starts at a styling node, before anything is billed (the engine refuses the same, with these codes). */
export type StylingRunProblem = StylingProblemCode | "STYLING_EXTRA_INPUTS" | "STYLING_PROMPT_STALE";

/** An MPW node in the chain that is not switched off rewrites the whole prompt, and its ordinal sentences with it. */
const mpwIsOn = (node: GraphNode): boolean => promptNodeKind(node) === "mpw" && (node.data.authModelNode === true || node.data.mpwEnabled !== false);

export function stylingRunProblems(nodes: readonly GraphNode[], edges: readonly GraphEdge[], imageId: string): StylingRunProblem[] {
  const image = nodes.find((node) => node.id === imageId);
  if (!image) return [];
  let chain: GraphNode[];
  try { chain = promptChain(nodes, edges, imageId); } catch { return []; }
  const head = chain[0];
  if (!head || promptNodeKind(head) !== "text" || !isStylingNodeData(head.data)) return [];
  const problems: StylingRunProblem[] = stylingProblems(head.data.slots);
  // The styling node's photos are the only photos this image node reads: its own references, other image edges and a switched-on MPW node break the ordinals.
  if (chain.slice(1).some(mpwIsOn) || (image.data.referenceImages?.length ?? 0) > 0 || edges.some((edge) => edge.target === imageId && edge.targetHandle !== "prompt-in")) problems.push("STYLING_EXTRA_INPUTS");
  if (head.data.prompt !== composeStylingPrompt(head.data.styling, head.data.slots).trim()) problems.push("STYLING_PROMPT_STALE");
  return problems;
}

/** The image nodes a styling node's prompt goes to directly, in graph order. */
export const stylingImageTargets = (nodes: readonly GraphNode[], edges: readonly GraphEdge[], stylingId: string): GraphNode[] =>
  nodes.filter((node) => node.type === "imageNode" && edges.some((edge) => edge.source === stylingId && edge.target === node.id && edge.targetHandle === "prompt-in"));

/** What the node's panel says before a run: the node's own problems, and those its image nodes add. Unique, in the order found. */
export function stylingPanelProblems(nodes: readonly GraphNode[], edges: readonly GraphEdge[], stylingId: string): StylingRunProblem[] {
  const node = nodes.find((entry) => entry.id === stylingId);
  if (!node) return [];
  const own: StylingRunProblem[] = stylingProblems(node.data.slots);
  if (node.data.prompt !== composeStylingPrompt(node.data.styling, node.data.slots).trim()) own.push("STYLING_PROMPT_STALE");
  const fed = stylingImageTargets(nodes, edges, stylingId).flatMap((target) => stylingRunProblems(nodes, edges, target.id));
  return [...new Set([...own, ...fed])];
}

/** The first image node among `ids` that a styling node feeds and that cannot run, with the problem; null when none blocks. */
export function stylingRunBlock(nodes: readonly GraphNode[], edges: readonly GraphEdge[], ids: readonly string[]): { nodeId: string; problem: StylingRunProblem } | null {
  for (const id of ids) {
    if (nodes.find((node) => node.id === id)?.type !== "imageNode") continue;
    const [problem] = stylingRunProblems(nodes, edges, id);
    if (problem) return { nodeId: id, problem };
  }
  return null;
}

/** The image node whose count and resolution the node's panel shows and edits: the first one its prompt goes to. */
export const stylingFedImage = (nodes: readonly GraphNode[], edges: readonly GraphEdge[], stylingId: string): GraphNode | undefined =>
  stylingImageTargets(nodes, edges, stylingId)[0];
