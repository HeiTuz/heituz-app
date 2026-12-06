import { composePrompt, type Workflow, type WorkflowNode } from "../../../shared/index.js";
import type { MpwEngineName, RunSettings } from "../../../shared/run/settings.js";

/**
 * The text that reaches an image node: which text and prompt-writing (MPW) nodes lead into its `prompt` port, in the order
 * the text travels (text first), and what each of them says. The rules are the node canvas's own (`promptChain`,
 * `preparedText`, `runMpwSelection`), because the engine now resolves the prompt the canvas used to.
 */

export class PromptChainError extends Error {
  constructor(readonly code: "WORKFLOW_PROMPT_CYCLE" | "WORKFLOW_PROMPT_SOURCE_UNSUPPORTED" | "MPW_INPUT_MISSING", message: string) {
    super(message);
  }
}

export interface PromptChain {
  /** The text node that starts the chain. */
  readonly text: WorkflowNode;
  /** The prompt-writing nodes after it, in order. A disabled one is still listed: it passes its text on. */
  readonly mpw: readonly WorkflowNode[];
}

const dataOf = (node: WorkflowNode): Record<string, unknown> => node.params;

/** The chain that feeds an image node's prompt, or null when nothing is connected to it (the node's own prompt is used). */
export function promptChainOf(workflow: Workflow, imageNodeId: string): PromptChain | null {
  const byId = new Map(workflow.nodes.map((node) => [node.id, node] as const));
  const incoming = (nodeId: string) => workflow.edges.find((edge) => edge.to.node === nodeId && edge.to.port === "prompt");
  const reverse: WorkflowNode[] = [];
  const seen = new Set<string>([imageNodeId]);
  let next = incoming(imageNodeId);
  if (!next) return null;
  while (next) {
    if (seen.has(next.from.node)) throw new PromptChainError("WORKFLOW_PROMPT_CYCLE", "워크플로 텍스트 연결에 순환이 있습니다.");
    seen.add(next.from.node);
    const node = byId.get(next.from.node);
    if (!node || (node.type !== "text.input" && node.type !== "mpw.enhance")) {
      throw new PromptChainError("WORKFLOW_PROMPT_SOURCE_UNSUPPORTED", "지원하지 않는 텍스트 입력 연결입니다.");
    }
    reverse.push(node);
    if (node.type === "text.input") break;
    next = incoming(node.id);
    if (!next) throw new PromptChainError("MPW_INPUT_MISSING", "MPW에 텍스트 입력을 연결하세요.");
  }
  const ordered = reverse.reverse();
  return { text: ordered[0]!, mpw: ordered.slice(1) };
}

export interface InsertedPromptParam { text?: unknown; placement?: unknown }

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function insertedPromptsOf(draft: Record<string, unknown> | undefined): Array<{ text: string; placement?: "before" | "after" }> {
  const list = draft?.insertedPrompts;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const item = asRecord(entry);
    return item && typeof item.text === "string" ? [{ text: item.text, ...(item.placement === "after" ? { placement: "after" as const } : item.placement === "before" ? { placement: "before" as const } : {}) }] : [];
  });
}

/**
 * What a text node writes: its prompt with the fragments the user inserted around it. A draft saved by an older build may still
 * carry `presetIds`; the built-in styles they named are gone, so they are not read.
 */
export function staticPromptText(text: WorkflowNode): string {
  const data = dataOf(text);
  const prompt = typeof data.prompt === "string" ? data.prompt : "";
  return composePrompt(prompt, insertedPromptsOf(asRecord(data.workflowDraft)));
}

export interface MpwSelection {
  readonly node: WorkflowNode;
  readonly enabled: boolean;
  readonly engine: MpwEngineName;
  /** The model the node or the panel names; empty when neither does (the engine fills in the lane's default). */
  readonly model: string;
}

/** Whether a prompt-writing node writes at all; one that is off passes its text on as it is. The one rule behind a run's selection and its dependencies. */
export function mpwEnabledOf(node: WorkflowNode): boolean {
  const data = dataOf(node);
  return Boolean(data.authModelNode) || data.mpwEnabled !== false;
}

export function mpwSelectionOf(node: WorkflowNode, prefs: NonNullable<RunSettings["mpw"]> | undefined): MpwSelection {
  const data = dataOf(node);
  const engines: readonly MpwEngineName[] = ["codex", "claude", "grok"];
  const own = engines.find((engine) => engine === data.mpwEngine);
  const engine: MpwEngineName = own ?? prefs?.engine ?? "codex";
  const ownModel = typeof data.mpwModel === "string" ? data.mpwModel.trim() : "";
  return { node, engine, model: ownModel || prefs?.models?.[engine] || "", enabled: mpwEnabledOf(node) };
}
