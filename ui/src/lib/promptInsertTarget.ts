import type { GraphNode } from "../store/storeDomainTypes";
import { isPickCanvasNode } from "../../../shared/workflow/pickNode";
import { isStylingNodeData } from "../../../shared/workflow/styling";
import { useAppStore } from "../store/useAppStore";
import { isLayersNodeLike, isSegmentNodeLike } from "./splitNode";
import { normalizeUIMode } from "./uiMode";

/**
 * Where the prompt builder and the prompt library put a prompt. On the create screen they feed the composer (no target). In the workflow
 * screen the composer is not there, so they feed the node that is selected: `node` names it; `blocked` says there is none that can take
 * a prompt (nothing or several selected, or a node with no prompt of its own such as a layers, segment or pick node, or one that is running).
 */
export type PromptInsertTarget =
  | { readonly kind: "node"; readonly nodeId: string; readonly prompt: string }
  | { readonly kind: "blocked"; readonly reason: "noSelection" | "noPrompt" };

/** The target in the workflow screen, from the nodes as they are; `undefined` anywhere else (the composer). Pure. */
export function insertTargetOf(workflowScreen: boolean, nodes: readonly GraphNode[]): PromptInsertTarget | undefined {
  if (!workflowScreen) return undefined;
  const selected = nodes.filter((node) => node.selected);
  const node = selected.length === 1 ? selected[0] : undefined;
  if (!node) return { kind: "blocked", reason: "noSelection" };
  const busy = node.data.status === "pending" || node.data.status === "reconciling";
  // A styling node composes its own prompt from its options and photos, so it takes no pasted one.
  if (busy || isLayersNodeLike(node) || isSegmentNodeLike(node) || isPickCanvasNode(node) || isStylingNodeData(node.data)) return { kind: "blocked", reason: "noPrompt" };
  return { kind: "node", nodeId: node.id, prompt: node.data.prompt };
}

/** The target for the screen that is open now. */
export function useInsertTarget(): PromptInsertTarget | undefined {
  const workflowScreen = useAppStore((s) => normalizeUIMode(s.uiMode) === "node");
  const nodes = useAppStore((s) => s.graphNodes);
  return insertTargetOf(workflowScreen, nodes);
}

/** A prompt added after what the node already says (a blank line between), or in its place. The node's own store action does the write. */
export function putPromptInNode(target: Extract<PromptInsertTarget, { kind: "node" }>, text: string, how: "append" | "replace"): void {
  const next = how === "replace" || target.prompt.trim() === "" ? text : `${target.prompt.replace(/\s+$/, "")}\n\n${text}`;
  useAppStore.getState().updateNodePrompt(target.nodeId, next);
}
