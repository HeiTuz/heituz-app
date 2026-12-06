import { imgSlotOf } from "../../shared/workflow/edgePorts.js";
import { parseVideoNodeOptions, videoModeOf, videoNodeIssues, VIDEO_NODE_MODEL, type VideoMode, type VideoNodeOptions } from "../../shared/workflow/videoNode.js";
import type { RunView } from "../../shared/run/view.js";
import { pickOutputFileOfGraph } from "./workflowPickNode.js";
import { splitOutputFile } from "./workflowSplitNode.js";
import { workflowNodeKind, type SessionGraph, type SessionGraphNode, type TemplateGraph } from "./workflowGraph.js";

/**
 * The video nodes of a saved workflow (MCP M3). A video node is not a step of the engine
 * plan: it runs on its own through the video route, after the image steps that feed it have results. These pure functions read
 * a session graph (and the run that made those results) the way the studio's video node does (ui/src/lib/grokVideoNode.ts):
 * the prompt from the linked text node or the node itself, the images from the generated results wired into `img1`..`imgN` in
 * slot order. One difference: a prompt linked from an MPW node is taken from that MPW step of the run, which the studio cannot
 * know before the run.
 */

export interface VideoNodeInput { readonly slot: number; readonly node: string; readonly kind: string }
export interface VideoNodeSummary {
  readonly node: string;
  readonly options: VideoNodeOptions | null;
  readonly inputs: readonly VideoNodeInput[];
  readonly promptFrom: "node" | "text" | "mpw";
}

const DATA_KEYS = { videoResolution: "videoResolution", videoAspectRatio: "videoAspectRatio", videoDuration: "videoDuration", videoImageRole: "videoImageRole" } as const;

function paramsOf(node: SessionGraphNode): Record<string, unknown> {
  return Object.fromEntries(Object.values(DATA_KEYS).flatMap((key) => (node.data[key] === undefined ? [] : [[key, node.data[key]]])));
}

const handleOf = (data: Record<string, unknown>, key: "sourceHandle" | "targetHandle"): string | null => (typeof data[key] === "string" ? data[key] as string : null);

function inputsOf(graph: SessionGraph, id: string): VideoNodeInput[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node] as const));
  return graph.edges.flatMap((edge) => {
    const slot = edge.target === id ? imgSlotOf(handleOf(edge.data, "targetHandle")) : null;
    const source = byId.get(edge.source);
    return slot === null || !source ? [] : [{ slot, node: source.id, kind: workflowNodeKind(source) }];
  }).sort((a, b) => a.slot - b.slot);
}

function promptEdgeSource(graph: SessionGraph, id: string): SessionGraphNode | null {
  const edge = graph.edges.find((entry) => entry.target === id && handleOf(entry.data, "targetHandle") === "prompt-in");
  return edge ? graph.nodes.find((node) => node.id === edge.source) ?? null : null;
}

export function videoNodesOf(graph: SessionGraph): VideoNodeSummary[] {
  return graph.nodes.filter((node) => workflowNodeKind(node) === "video").map((node) => {
    const parsed = parseVideoNodeOptions(paramsOf(node));
    const linked = promptEdgeSource(graph, node.id);
    const promptFrom = !linked ? "node" : workflowNodeKind(linked) === "mpw" ? "mpw" : "text";
    return { node: node.id, options: parsed.ok ? parsed.options : null, inputs: inputsOf(graph, node.id), promptFrom };
  });
}

/**
 * A text-to-video workflow: video nodes and no image node, so the engine has no step to plan and each video node is made
 * straight from its prompt (heituz workflow video without --run).
 */
export function isVideoOnlyWorkflow(graph: SessionGraph | TemplateGraph): boolean {
  const kinds = graph.nodes.map((node) => workflowNodeKind(node));
  return kinds.includes("video") && !kinds.includes("image");
}

/** Stored image filenames of a node in a run, in order (empty when the run made none for it). */
function filesOf(view: RunView | null, node: string): string[] {
  const steps = (view?.steps ?? []).filter((step) => step.nodeId === node);
  return steps.flatMap((step) => step.attempts.filter((attempt) => attempt.state === "succeeded")
    .flatMap((attempt) => (attempt.results?.length ? attempt.results : attempt.result ? [attempt.result] : []).map((result) => result.filename)));
}

function mpwTextOf(view: RunView | null, node: string): string | null {
  const step = (view?.steps ?? []).find((entry) => entry.nodeId === node);
  const texts = step ? [...step.attempts.filter((attempt) => attempt.state === "succeeded").map((attempt) => attempt.resultText), step.resultText] : [];
  return texts.find((text): text is string => typeof text === "string" && text.trim() !== "")?.trim() ?? null;
}

function generatedName(url: unknown): string | null {
  if (typeof url !== "string" || !url.startsWith("/generated/")) return null;
  const name = decodeURIComponent(url.slice("/generated/".length));
  return /^[^/\\]+\.(png|jpe?g|webp)$/i.test(name) ? name : null;
}

export type WorkflowVideoRefusal = { readonly ok: false; readonly code: string; readonly message: string };
export type WorkflowVideoRequest =
  | { readonly ok: true; readonly body: Record<string, unknown>; readonly mode: VideoMode; readonly images: readonly string[] }
  | WorkflowVideoRefusal;

const refuse = (code: string, message: string): WorkflowVideoRefusal => ({ ok: false, code, message });

function promptFor(graph: SessionGraph, node: SessionGraphNode, view: RunView | null): string | WorkflowVideoRefusal {
  const linked = promptEdgeSource(graph, node.id);
  if (linked && workflowNodeKind(linked) === "mpw") {
    return mpwTextOf(view, linked.id) ?? refuse("WORKFLOW_VIDEO_PROMPT_MISSING", `MPW node ${linked.id} has no finished text in this run; run the workflow first and pass its run`);
  }
  const text = String((linked ?? node).data.prompt ?? "").trim();
  return text || refuse("WORKFLOW_VIDEO_PROMPT_MISSING", `video node ${node.id} has no prompt`);
}

function imagesFor(graph: SessionGraph, id: string, view: RunView | null): string[] | WorkflowVideoRefusal {
  const names: string[] = [];
  for (const input of inputsOf(graph, id)) {
    const split = input.kind === "layers" || input.kind === "segment";
    if (input.kind !== "image" && !split && input.kind !== "pick") return refuse("WORKFLOW_VIDEO_INPUT_UNSUPPORTED", `img${input.slot} of ${id} comes from a ${input.kind} node; a video takes generated images only`);
    const source = graph.nodes.find((node) => node.id === input.node)!;
    // A split node is no step of a run: the one file it shows now (the picked layer or cut-out) is what it hands on, as in the app.
    if (split) {
      const picked = splitOutputFile(source.data)?.filename;
      if (!picked) return refuse("DERIVED_NODE_NOT_RUN", `split node ${input.node} (img${input.slot}) shows no result; split nodes run only in the app: run it there, then run the video`);
      names.push(picked);
      continue;
    }
    // A pick node is app-only too: the file it hands on is read only when its saved output is the one the shared judgement gives.
    if (input.kind === "pick") {
      const picked = pickOutputFileOfGraph(graph, input.node);
      if (picked.ok === false) return refuse("DERIVED_NODE_NOT_RUN", `pick node ${input.node} (img${input.slot}) has no image to hand on (${picked.reason}); a pick node is set in the app: run its split node and choose a result there, then run the video`);
      names.push(picked.file.filename);
      continue;
    }
    const name = filesOf(view, input.node)[0] ?? generatedName(source.data.imageUrl);
    if (!name) return refuse("WORKFLOW_VIDEO_IMAGE_MISSING", `image node ${input.node} (img${input.slot}) has no result yet; wait for the run to succeed`);
    names.push(name);
  }
  return names;
}

/** The request the video route is sent for one video node of a session, or why it cannot be sent yet. */
export function buildWorkflowVideoRequest(graph: SessionGraph, id: string, view: RunView | null, ids: { requestId: string; sessionId: string }): WorkflowVideoRequest {
  const node = graph.nodes.find((entry) => entry.id === id);
  if (!node || workflowNodeKind(node) !== "video") return refuse("WORKFLOW_VIDEO_NODE_NOT_FOUND", `${id} is not a video node of this session`);
  const parsed = parseVideoNodeOptions(paramsOf(node));
  if (parsed.ok === false) return refuse("WORKFLOW_VIDEO_OPTIONS_INVALID", parsed.issue.message);
  const prompt = promptFor(graph, node, view);
  if (typeof prompt !== "string") return prompt;
  const images = imagesFor(graph, id, view);
  if (!Array.isArray(images)) return images;
  const issue = videoNodeIssues(paramsOf(node), images.length)[0];
  if (issue) return refuse("WORKFLOW_VIDEO_LIMIT", issue.message);
  const mode = videoModeOf(parsed.options.imageRole, images.length);
  const { duration, resolution, aspectRatio } = parsed.options;
  return { ok: true, mode, images, body: {
    prompt, provider: "grok", model: VIDEO_NODE_MODEL, mode, duration, resolution, aspectRatio, sessionId: ids.sessionId, clientNodeId: id, requestId: ids.requestId,
    ...(mode === "image-to-video" ? { sourceFilename: images[0] } : {}), ...(mode === "reference-to-video" ? { referenceFilenames: images } : {}),
  } };
}
