import { imgSlotOf } from "../../../shared/workflow/edgePorts";
import { referencePathsOf } from "../../../shared/workflow/referencePaths";
import { isStylingNodeData } from "../../../shared/workflow/styling";
import {
  VIDEO_NODE_MODEL, parseVideoNodeOptions, videoMaxImages, videoModeOf, videoNodeIssues,
  type VideoImageRole, type VideoIssueReason, type VideoMode, type VideoNodeOptions,
} from "../../../shared/workflow/videoNode";
import type { GraphEdge, GraphNode } from "../store/storeTypes";
import type { VideoGenerateRequest } from "./api-generation";
import { generatedSourceFilename } from "./generatedSource";
import { composePrompt } from "./promptInput";
import { isPickNode, isSplitNode } from "./splitNodeKind";
import { isVideoNode } from "./videoNodeKind";
import { incomingPromptEdge, promptNodeKind } from "./workflowPrompt";

export { isVideoNode };

/**
 * What keeps a Grok Video node from running. `limit` reasons carry the shared rule that failed; the rest are wiring problems the
 * shared graph cannot see because they depend on what the canvas holds (a finished file, a text that was run, an element).
 */
export type VideoNodeFailure =
  | "prompt" | "promptSource" | "stylingSource" | "mpwNotRun" | "imageMissing" | "splitNotRun" | "pickNotReady" | "notImage" | "batchOutput" | "elementMissing" | "elementUnresolved"
  | "mixedInputs" | "videoOutput" | VideoIssueReason;

/** One connected image, before it is read: a generated file, an image the node holds as data, or an element (image-load) node. */
export type VideoInput =
  | { readonly kind: "file"; readonly slot: number; readonly filename: string }
  | { readonly kind: "data"; readonly slot: number; readonly dataUrl: string }
  | { readonly kind: "paths"; readonly slot: number; readonly nodeId: string; readonly paths: readonly string[]; readonly count: number }
  | { readonly kind: "element"; readonly slot: number; readonly nodeId: string; readonly elementId: string; readonly count: number };

/** An image ready to send: by generated filename or as a data URL. The route takes a lone data URL the same as a filename. */
export type VideoImage = { readonly filename: string } | { readonly dataUrl: string };

export type VideoNodePlan =
  | { readonly ok: true; readonly options: VideoNodeOptions; readonly prompt: string; readonly inputs: readonly VideoInput[]; readonly imageCount: number }
  | { readonly ok: false; readonly reason: VideoNodeFailure; readonly detail?: string; readonly slot?: number };

export type VideoNodeRequest =
  | { readonly ok: true; readonly request: VideoGenerateRequest; readonly mode: VideoMode; readonly options: VideoNodeOptions; readonly images: number; readonly prompt: string }
  | { readonly ok: false; readonly reason: VideoNodeFailure; readonly detail?: string; readonly slot?: number };

export type Slotted = { readonly edge: GraphEdge; readonly slot: number };

export function videoParamsOf(node: GraphNode): Record<string, unknown> {
  const { videoResolution, videoAspectRatio, videoDuration, videoImageRole } = node.data;
  return { ...(videoResolution === undefined ? {} : { videoResolution }), ...(videoAspectRatio === undefined ? {} : { videoAspectRatio }),
    ...(videoDuration === undefined ? {} : { videoDuration }), ...(videoImageRole === undefined ? {} : { videoImageRole }) };
}

/** The image edges of a node by slot (`img1`, `img2`, ...), in slot order. */
export function slottedEdges(edges: readonly GraphEdge[], id: string): Slotted[] {
  return edges.flatMap((edge) => { const slot = edge.target === id ? imgSlotOf(edge.targetHandle) : null; return slot === null ? [] : [{ edge, slot }]; })
    .sort((a, b) => a.slot - b.slot);
}

export const videoRoleOf = (node: GraphNode): VideoImageRole => node.data.videoImageRole === "reference" ? "reference" : "start";

/** How many image sockets the node draws: its stored count held to what its role takes, and never below a slot that has an edge. */
export function videoSlotCount(node: GraphNode, edges: readonly GraphEdge[]): number {
  const stored = typeof node.data.inputCount === "number" && Number.isInteger(node.data.inputCount) ? node.data.inputCount : 1;
  const highest = slottedEdges(edges, node.id).at(-1)?.slot ?? 0;
  return Math.max(Math.min(Math.max(stored, 1), videoMaxImages(videoRoleOf(node))), highest, 1);
}

/** The prompt the node would send: its text/MPW source, or its own text when nothing is wired to the prompt socket. */
export function videoPromptOf(nodes: readonly GraphNode[], edges: readonly GraphEdge[], node: GraphNode): { text: string } | { reason: "promptSource" | "stylingSource" | "mpwNotRun" } {
  const link = incomingPromptEdge(edges, node.id);
  if (!link) return { text: node.data.prompt.trim() };
  const source = nodes.find((entry) => entry.id === link.source);
  const kind = source ? promptNodeKind(source) : null;
  if (!source || !kind) return { reason: "promptSource" };
  // A styling node's sentences name photo ordinals that a video request does not carry.
  if (kind === "text" && isStylingNodeData(source.data)) return { reason: "stylingSource" };
  if (kind === "text") return { text: composePrompt(source.data.prompt, source.data.workflowDraft?.insertedPrompts ?? []).trim() };
  // An MPW sentence exists only after the step that writes it has run (an image node it feeds, or the MPW step itself); its
  // saved result is what a video can use. An unrun or failed one is a stated precondition, never a guess.
  const output = source.data.workflowPhase === "ready" ? (source.data.workflowOutput ?? "").trim() : "";
  return output ? { text: output } : { reason: "mpwNotRun" };
}

const isElementNode = (node: GraphNode): boolean => node.type === "elementReferenceNode" || node.data.nodeType === "element-reference";

/** One connected image edge as the input it is, or why it cannot be one. Shared by the video nodes. */
export function inputOf(nodes: readonly GraphNode[], { edge, slot }: Slotted): VideoInput | { reason: VideoNodeFailure; slot: number } {
  const source = nodes.find((entry) => entry.id === edge.source);
  if (source && isElementNode(source)) {
    const data = source.data as unknown as Record<string, unknown>;
    const elementId = typeof data.elementId === "string" ? data.elementId : "";
    if (data.missing === true) return { reason: "elementMissing", slot };
    if (!elementId) {
      const paths = referencePathsOf(data.referencePaths);
      return paths ? { kind: "paths", slot, nodeId: source.id, paths, count: paths.length } : { reason: "elementMissing", slot };
    }
    const count = typeof data.refCount === "number" && Number.isInteger(data.refCount) && data.refCount > 0 ? data.refCount : 1;
    return { kind: "element", slot, nodeId: source.id, elementId, count };
  }
  // A split node (layers or segment) hands on the one file it shows now: the picked layer or cut-out, as `serverNodeId`/`imageUrl`, the same file the
  // CLI reads (bin/lib/workflowVideo.ts). It is no step the video can make first, so one that shows nothing is a stated precondition, never a run.
  if (source && isSplitNode(source)) {
    const file = generatedSourceFilename(source.data.imageUrl);
    return file && !file.includes("/") && source.data.serverNodeId ? { kind: "file", slot, filename: file } : { reason: "splitNotRun", slot };
  }
  // A pick node hands on one file of a split node's result the same way, but only while its choice is still that result's (the derivation
  // empties `serverNodeId` and `imageUrl` otherwise): the stated precondition differs, because the way out does (choose again, not run).
  if (source && isPickNode(source)) {
    const file = generatedSourceFilename(source.data.imageUrl);
    return file && !file.includes("/") && source.data.serverNodeId ? { kind: "file", slot, filename: file } : { reason: "pickNotReady", slot };
  }
  if (source?.type !== "imageNode" || isVideoNode(source) || source.data.video) return { reason: "notImage", slot };
  if (edge.sourceHandle === "images-out") return { reason: "batchOutput", slot };
  const url = source.data.imageUrl;
  if (typeof url === "string" && url.startsWith("data:image/")) return { kind: "data", slot, dataUrl: url };
  const filename = generatedSourceFilename(url);
  if (!filename) return { reason: url ? "notImage" : "imageMissing", slot };
  return { kind: "file", slot, filename };
}

/** The image nodes wired into the video node's slots that have no result yet, in slot order, each once. */
export function missingImageInputs(nodes: readonly GraphNode[], edges: readonly GraphEdge[], id: string): string[] {
  const missing = slottedEdges(edges, id).flatMap((slotted) => {
    const input = inputOf(nodes, slotted);
    return "reason" in input && input.reason === "imageMissing" ? [slotted.edge.source] : [];
  });
  return [...new Set(missing)];
}

/**
 * What a video node would send, before any image is read: options, prompt and the connected inputs in socket order. An element
 * counts as the number of photos it holds (its `refCount`) until it is read; the real count is judged again once it is.
 */
export function planVideoNode(nodes: readonly GraphNode[], edges: readonly GraphEdge[], id: string): VideoNodePlan {
  const node = nodes.find((entry) => entry.id === id);
  if (!node) return { ok: false, reason: "duration" };
  const parsed = parseVideoNodeOptions(videoParamsOf(node));
  if (parsed.ok === false) return { ok: false, reason: parsed.issue.reason, detail: parsed.issue.message };
  if (edges.some((edge) => edge.source === id)) return { ok: false, reason: "videoOutput" };
  const prompt = videoPromptOf(nodes, edges, node);
  if ("reason" in prompt) return { ok: false, reason: prompt.reason };
  if (!prompt.text) return { ok: false, reason: "prompt" };
  const inputs: VideoInput[] = [];
  for (const slotted of slottedEdges(edges, id)) {
    const input = inputOf(nodes, slotted);
    if ("reason" in input) return { ok: false, ...input };
    inputs.push(input);
  }
  // A first frame is one picture: of an element, its first photo.
  const imageCount = inputs.reduce((sum, input) => sum + ((input.kind === "element" || input.kind === "paths") && parsed.options.imageRole === "reference" ? input.count : 1), 0);
  const issue = videoNodeIssues(videoParamsOf(node), imageCount)[0];
  if (issue) return { ok: false, reason: issue.reason, detail: issue.message };
  return { ok: true, options: parsed.options, prompt: prompt.text, inputs, imageCount };
}

/** The data URLs of one element, read by the caller (the store), keyed by the element node's id. */
export type ResolvedElements = ReadonlyMap<string, readonly string[]>;

/** What the caller has read for a plan: the photos of each element node, and (when files and data would mix) each generated file as data. */
export interface ResolvedInputs { readonly elements?: ResolvedElements; readonly files?: ReadonlyMap<string, string> }

/**
 * The images in socket order as they will be sent, or the reason one cannot be: an element that was not read, or a mix of
 * generated files and data URLs (the route lists data URLs before filenames, so a mix is first made all data by the caller).
 */
export function videoImagesOf(plan: Extract<VideoNodePlan, { ok: true }>, resolved: ResolvedInputs): { images: VideoImage[] } | { reason: VideoNodeFailure; slot?: number } {
  const images: VideoImage[] = [];
  for (const input of plan.inputs) {
    if (input.kind === "file") images.push({ filename: input.filename });
    else if (input.kind === "data") images.push({ dataUrl: input.dataUrl });
    else {
      const read = resolved.elements?.get(input.nodeId);
      if (!read || read.length === 0) return { reason: "elementUnresolved", slot: input.slot };
      // A first frame is the first photo of the element; references take all of them, in the element's order.
      images.push(...(plan.options.imageRole === "start" ? read.slice(0, 1) : read).map((dataUrl) => ({ dataUrl })));
    }
  }
  const files = images.filter((image) => "filename" in image).length;
  if (files === 0 || files === images.length) return { images };
  const converted: VideoImage[] = [];
  for (const image of images) {
    const data = "filename" in image ? resolved.files?.get(image.filename) : image.dataUrl;
    if (!data) return { reason: "mixedInputs" };
    converted.push({ dataUrl: data });
  }
  return { images: converted };
}

/**
 * The request the classic video path is sent for one video node, or the first thing that keeps the node from running.
 * Every limit is judged by the shared rules (shared/workflow/videoNode.ts), the same ones the video route applies, on the
 * number of images really read (an element can hold several).
 */
export function buildVideoNodeRequest(
  nodes: readonly GraphNode[], edges: readonly GraphEdge[], id: string, ids: { readonly requestId: string; readonly sessionId: string | null },
  resolved: ResolvedInputs = {},
): VideoNodeRequest {
  const plan = planVideoNode(nodes, edges, id);
  if (plan.ok === false) return plan;
  const read = videoImagesOf(plan, resolved);
  if ("reason" in read) return { ok: false, ...read };
  const node = nodes.find((entry) => entry.id === id)!;
  const issue = videoNodeIssues(videoParamsOf(node), read.images.length)[0];
  if (issue) return { ok: false, reason: issue.reason, detail: issue.message };
  const { options } = plan;
  const mode = videoModeOf(options.imageRole, read.images.length);
  const filenames = read.images.flatMap((image) => "filename" in image ? [image.filename] : []);
  const dataUrls = read.images.flatMap((image) => "dataUrl" in image ? [image.dataUrl] : []);
  const request: VideoGenerateRequest = {
    prompt: plan.prompt, provider: "grok", model: VIDEO_NODE_MODEL, mode, duration: options.duration, resolution: options.resolution,
    aspectRatio: options.aspectRatio, sessionId: ids.sessionId, clientNodeId: id, requestId: ids.requestId,
    ...(mode === "image-to-video" ? (filenames[0] ? { sourceFilename: filenames[0] } : { sourceImage: dataUrls[0]! }) : {}),
    ...(mode === "reference-to-video" ? (filenames.length > 0 ? { referenceFilenames: filenames } : { referenceImages: dataUrls }) : {}),
  };
  return { ok: true, request, mode, options, images: read.images.length, prompt: plan.prompt };
}
