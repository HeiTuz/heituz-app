import type { GraphEdge, GraphNode, ImageNodeData } from "../store/storeTypes";
import type { MpwSelection } from "../../../lib/mpw/service";
import { MpwError, validFinalPrompt } from "../../../lib/mpw/service";
import { composePrompt } from './promptInput';
import { workflowReferenceSignature } from './mpwReferences';
import { validateMpwReferences, validMpwInput, type MpwReference } from '../../../lib/mpw/references';
import { mpwSelfExpansion, mpwSpreadOf, type MpwSelfExpansion, type MpwVariation } from '../../../lib/mpw/target';
import { feedCount, variationPlace, type VariationFeed } from '../../../shared/workflow/mpwVariation';
import { PICK_RENDERER, isPickCanvasNode } from '../../../shared/workflow/pickNode';
import { SPLIT_RENDERERS, splitNodeTypeOfCanvasNode } from '../../../shared/workflow/splitNodes';

export function promptNodeKind(node: { type?: string; data?: Record<string, unknown> }): "text" | "mpw" | null {
  if (node.type === "mpwNode" || node.data?.nodeType === "mpw") return "mpw";
  if (node.type === "textNode" || node.type === "prompt" || node.data?.nodeType === "text-input" || node.data?.kind === "prompt") return "text";
  return null;
}

/** The sink that shows and saves the sentence of a text or MPW node. It makes no request and is never a generation node. */
export function isTextSaveNode(node: { type?: string; data?: Record<string, unknown> } | undefined): boolean {
  return node?.type === "textSaveNode" || node?.data?.nodeType === "text-save";
}

/** The Grok account video node. It runs through the video route on its own button, so no image run, plan or dirty mark includes it. */
export function isVideoGenerateNode(node: { type?: string; data?: Record<string, unknown> } | undefined): boolean {
  return node?.type === "videoNode" || node?.data?.nodeType === "video-generate";
}

export function workflowRenderer(type: string | undefined, data: Record<string, unknown>): string {
  const kind = promptNodeKind({ type, data });
  const renderer = kind === "text" ? "textNode" : kind === "mpw" ? "mpwNode" : data.nodeType === "text-save" || type === "textSaveNode" ? "textSaveNode" : data.nodeType === "video-generate" || type === "videoNode" ? "videoNode" : data.nodeType === "fal-video" || type === "falVideoNode" ? "falVideoNode" : data.nodeType === "element-reference" ? "elementReferenceNode" : data.nodeType === "image-save" || type === "imageSaveNode" ? "imageSaveNode" : "imageNode";
  // A split node (layers, segment) is no image node: it takes its own renderer instead of the default one (same precedence as shared workflowTypeOfCanvasNode).
  const split = renderer === "imageNode" ? splitNodeTypeOfCanvasNode({ type, data }) : null;
  if (split !== null) return SPLIT_RENDERERS[split];
  // Likewise a pick node: it has its own renderer, and the generic image-node one is only what an unknown node falls back to.
  return renderer === "imageNode" && isPickCanvasNode({ type, data }) ? PICK_RENDERER : renderer;
}

export function incomingPromptEdge(edges: readonly GraphEdge[], target: string) {
  return edges.find(edge => edge.target === target && edge.targetHandle === "prompt-in");
}

export function promptChain(nodes: readonly GraphNode[], edges: readonly GraphEdge[], target: string): GraphNode[] {
  const result: GraphNode[] = [], seen = new Set([target]);
  let next = incomingPromptEdge(edges, target);
  while (next) {
    if (seen.has(next.source)) throw new MpwError("WORKFLOW_PROMPT_CYCLE", "The text links of the workflow form a cycle.");
    seen.add(next.source);
    const node = nodes.find(item => item.id === next!.source);
    if (!node || !promptNodeKind(node)) throw new MpwError("WORKFLOW_PROMPT_UNSUPPORTED", "A text link points at a node that is not a prompt node.");
    result.unshift(node);
    if (promptNodeKind(node) === "text") break;
    next = incomingPromptEdge(edges, node.id);
    if (!next) throw new MpwError("WORKFLOW_MPW_NEEDS_INPUT", "An MPW node has no text input.");
  }
  return result;
}

export function promptSignature(nodes: readonly GraphNode[], edges: readonly GraphEdge[], target: string): string {
  const data = nodes.find(n => n.id === target)?.data;
  return JSON.stringify({ chain: promptChain(nodes, edges, target).map(n => [n.id, n.type, n.data.prompt, n.data.mpwEnabled, n.data.authModelNode, n.data.mpwEngine, n.data.mpwModel,n.data.workflowDraft,variationFor(n, nodes, edges, target) ?? null]), target: [data?.prompt, data?.model, data?.provider, data?.size, data?.referenceImages,data?.workflowDraft], references: workflowReferenceSignature(nodes, edges, target) });
}
/** The text node's own text, the same one the server composes (`staticPromptText`); a draft's `presetIds` are not read. */
function preparedText(node:GraphNode,references:readonly MpwReference[]):string {
  return validMpwInput(composePrompt(node.data.prompt,node.data.workflowDraft?.insertedPrompts??[]), references);
}

type PromptDependencies = {
  defaults: MpwSelection & { models?: Record<MpwSelection["engine"], string> };
  signal: AbortSignal;
  references?: MpwReference[];
  /** The user-facing text of a failed enhancement, shown on the node. The renderer passes its dictionary-backed one; without it the node shows none. */
  describeError?(error: unknown): string;
  /** The image model the final text is for. Ids only: the server decides the prompt cap and the model's own expansion. */
  target?: { provider: string; model: string };
  enhance(input: { input: string; engine: MpwSelection["engine"]; model: string; references?: MpwReference[]; target?: { provider: string; model: string }; variation?: MpwVariation; signal: AbortSignal }): Promise<{ finalPrompt: string }>;
  onState?(id: string, state: Partial<ImageNodeData>): void;
};

export const mpwNodeSpread = (node: GraphNode) => mpwSpreadOf(node.data.mpwVariation);

/** The image nodes a prompt writer feeds directly, in graph order: the batch its spread varies (the engine counts the same nodes). */
export function mpwPromptTargets(nodes: readonly GraphNode[], edges: readonly GraphEdge[], writer: string): string[] {
  return nodes.filter(node => node.type === "imageNode" && edges.some(edge => edge.source === writer && edge.target === node.id && edge.targetHandle === "prompt-in"))
    .map(node => node.id);
}

export function mpwSelfExpandingTarget(nodes: readonly GraphNode[], edges: readonly GraphEdge[], writer: string, panelModel?: string): { model: string; expansion: Exclude<MpwSelfExpansion, "none"> } | undefined {
  for (const id of mpwPromptTargets(nodes, edges, writer)) {
    const model = nodes.find(node => node.id === id)?.data.model || panelModel;
    const expansion = mpwSelfExpansion(model);
    if (model && expansion !== "none") return { model, expansion };
  }
  return undefined;
}

/** The writer's batch as the engine counts it: the image nodes it feeds directly, each with its `n` (U3c). */
function mpwBatchFeeds(nodes: readonly GraphNode[], edges: readonly GraphEdge[], writer: string): VariationFeed[] {
  return mpwPromptTargets(nodes, edges, writer).map(id => ({ id, count: feedCount(nodes.find(node => node.id === id)?.data.n) }));
}

/** How many images the writer's batch makes: the number its spread varies. */
export function mpwBatchImageCount(nodes: readonly GraphNode[], edges: readonly GraphEdge[], writer: string): number {
  return mpwBatchFeeds(nodes, edges, writer).reduce((sum, feed) => sum + feed.count, 0);
}

/**
 * The place of the target's first image in the writer's batch; no variation for a one-image batch or an unset spread. The
 * canvas writes one text per node, the engine's first image's: the other images get theirs when the run plans them.
 */
function variationFor(node: GraphNode, nodes: readonly GraphNode[], edges: readonly GraphEdge[], target: string): MpwVariation | undefined {
  const spread = mpwNodeSpread(node);
  if (!spread) return undefined;
  const place = variationPlace(mpwBatchFeeds(nodes, edges, node.id), target, 1);
  return place ? { ...place, spread } : undefined;
}

async function enhanceNode(node: GraphNode, input: string, deps: PromptDependencies, variation?: MpwVariation): Promise<string> {
  if (deps.signal.aborted) throw new DOMException("Canceled", "AbortError");
  if (node.data.mpwEnabled === false && !node.data.authModelNode) { deps.onState?.(node.id, { workflowOutputs: undefined, workflowPhase: "ready", workflowOutput: input, workflowError: "" }); return input; }
  deps.onState?.(node.id, { workflowOutputs: undefined, workflowPhase: "preparing", workflowOutput: "", workflowError: "" });
  const engine = node.data.mpwEngine ?? deps.defaults.engine;
  const model = node.data.mpwModel?.trim() || (deps.defaults.models ? deps.defaults.models[engine] : deps.defaults.model);
  try {
    const output = await deps.enhance({ input, engine, model, ...(deps.references?.length ? { references: deps.references } : {}), ...(deps.target ? { target: deps.target } : {}), ...(variation ? { variation } : {}), signal: deps.signal });
    if (deps.signal.aborted) throw new DOMException("Canceled", "AbortError");
    const finalPrompt = validFinalPrompt(output.finalPrompt);
    deps.onState?.(node.id, { workflowOutputs: undefined, workflowPhase: "ready", workflowOutput: finalPrompt });
    return finalPrompt;
  } catch (error) {
    deps.onState?.(node.id, { workflowOutputs: undefined, workflowPhase: deps.signal.aborted ? "canceled" : "error", workflowOutput: "", workflowError: deps.signal.aborted ? "" : deps.describeError?.(error) ?? "" });
    throw error;
  }
}

/** Prompt preparation inside the existing image-node executor; no separate job engine. */
export async function resolveWorkflowPrompt(nodes: readonly GraphNode[], edges: readonly GraphEdge[], target: string, deps: PromptDependencies): Promise<string> {
  const chain = promptChain(nodes, edges, target);
  if (!chain.length) return validMpwInput(nodes.find(node => node.id === target)?.data.prompt, []);
  const references = validateMpwReferences(deps.references ?? (nodes.find(n => n.id === target)?.data.referenceImages ?? []).map((dataUrl, index) => ({ dataUrl, role: 'reference', name: `Reference ${index + 1}` })));
  const preparedDeps = { ...deps, references };
  let text = "";
  for (const node of chain) {
    text = promptNodeKind(node) === "text" ? preparedText(node,references) : await enhanceNode(node, text, preparedDeps, variationFor(node, nodes, edges, target));
  }
  if (deps.signal.aborted) throw new DOMException("Canceled", "AbortError");
  return chain.some(node => promptNodeKind(node) === "mpw" && (node.data.authModelNode || node.data.mpwEnabled !== false)) ? validFinalPrompt(text) : validMpwInput(text, []);
}

function savedVariation(data: ImageNodeData): { mpwVariation?: { spread: string } } {
  const spread = mpwSpreadOf(data.mpwVariation);
  return spread ? { mpwVariation: { spread } } : {};
}

export function savedPromptNodeData(data: ImageNodeData): Record<string, unknown> {
  const kind = promptNodeKind({ data });
  if (!kind) return { ...data };
  return { clientId: data.clientId, nodeType: kind === "text" ? "text-input" : "mpw", prompt: data.prompt,
    ...(data.characterSheet ? { characterSheet: { ...data.characterSheet } } : {}),
    ...(data.styling ? { styling: structuredClone(data.styling) } : {}),
    ...(data.slots ? { slots: structuredClone(data.slots) } : {}),
    ...(data.referenceImages ? { referenceImages: [...data.referenceImages] } : {}),
    ...(data.workflowDraft?{workflowDraft:structuredClone(data.workflowDraft)}:{}),
    serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "empty", pendingRequestId: null,
    // The switch is gone: only a saved boolean (an older graph, or a form binding) is kept as it stands; absent stays absent.
    ...(kind === "mpw" ? { ...(data.outputCollapsed ? { outputCollapsed: true } : {}), ...(typeof data.mpwEnabled === "boolean" ? { mpwEnabled: data.mpwEnabled } : {}), ...(data.authModelNode ? { authModelNode: true } : {}), mpwEngine: data.mpwEngine, mpwModel: data.mpwModel, ...savedVariation(data) } : {}) };
}
