import { referencePathsOf } from "../../shared/workflow/referencePaths.js";
import { assignInputPorts } from "../../shared/workflow/edgePorts.js";
import { isStylingNodeData } from "../../shared/workflow/styling.js";
import { applyStylingEdit, parseOptionsEdit, parseSlotsEdit, stylingCurrent, type StylingOptionsEdit, type StylingSlotsEdit } from "./workflowStylingEdit.js";
import { PICK_DATA_NODE_TYPE, isPickCanvasNode } from "../../shared/workflow/pickNode.js";
import { SPLIT_DATA_NODE_TYPES, splitNodeTypeOfCanvasNode } from "../../shared/workflow/splitNodes.js";
import { falVideoCurrent, falVideoListing } from "./workflowFalVideoNode.js";
import { VIDEO_EDIT_FIELDS, VIDEO_EDIT_KEYS, videoCurrent, videoEditValues, videoInputSlots, videoListing, videoSessionData } from "./workflowVideoNode.js";
import { pickListing } from "./workflowPickNode.js";
import { splitListing } from "./workflowSplitNode.js";
import { QUALITY_VOCABULARY, draftQualityOf, generatorQualities, withDraftQuality } from "./workflowQualityEdit.js";

/**
 * A saved node template as `heituz workflow` turns it into a session graph: the same shape the studio saves after
 * "open as a new session" (ui/src/lib/nodeStudioGraph.ts normalizeTemplateGraph, then storeGraphSave.ts), so the
 * server plans the graph a CLI or MCP client made exactly as it plans the one the app made.
 */

export interface TemplateGraphNode { id: string; type?: string; position?: { x?: number; y?: number }; data?: Record<string, unknown> }
export interface TemplateGraphEdge { id: string; source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null; data?: Record<string, unknown> }
export interface TemplateGraph { nodes: TemplateGraphNode[]; edges: TemplateGraphEdge[] }

export interface SessionGraphNode { id: string; x: number; y: number; data: Record<string, unknown> }
export interface SessionGraphEdge { id: string; source: string; target: string; data: Record<string, unknown> }
export interface SessionGraph { nodes: SessionGraphNode[]; edges: SessionGraphEdge[] }

function hasReference(data: Record<string, unknown>): boolean {
  return data.missing !== true && (data.referencePaths !== undefined ? referencePathsOf(data.referencePaths) !== null : asText(data.elementId) !== null);
}

export type WorkflowNodeKind = "text" | "mpw" | "image" | "save" | "textSave" | "element" | "video" | "falVideo" | "layers" | "segment" | "pick";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** The renderer rule of ui/src/lib/workflowPrompt.ts (promptNodeKind + workflowRenderer). */
export function workflowNodeKind(node: { type?: string; data?: Record<string, unknown> }): WorkflowNodeKind {
  const data = node.data ?? {};
  if (node.type === "mpwNode" || data.nodeType === "mpw") return "mpw";
  if (node.type === "textNode" || node.type === "prompt" || data.nodeType === "text-input" || data.kind === "prompt") return "text";
  if (data.nodeType === "element-reference") return "element";
  if (data.nodeType === "image-save" || node.type === "imageSaveNode") return "save";
  // A sink for the text of a prompt node: it makes no request, so it is never the run target.
  if (data.nodeType === "text-save" || node.type === "textSaveNode") return "textSave";
  // A Grok Video node is not a generator: the image run never plans it, so it must not be taken for the run target.
  if (data.nodeType === "fal-video" || node.type === "falVideoNode") return "falVideo";
  if (data.nodeType === "video-generate" || node.type === "videoNode") return "video";
  // The split nodes are not generators either (the image run never plans them); left to the default they would be taken for run targets.
  const split = splitNodeTypeOfCanvasNode(node);
  if (split !== null) return split === "image.layers" ? "layers" : "segment";
  // The pick node is no generator either: the image run never plans it.
  if (isPickCanvasNode(node)) return "pick";
  return "image";
}

const isPrompt = (kind: WorkflowNodeKind): boolean => kind === "text" || kind === "mpw";

/** The graph to save: transient fields reset, the prompt nodes typed in data, handles as the studio names them. */
export function sessionGraphOfTemplate(graph: TemplateGraph): SessionGraph {
  const kinds = new Map(graph.nodes.map((node) => [node.id, workflowNodeKind(node)]));
  const slots = videoInputSlots(graph, kinds);
  const nodes = graph.nodes.map((node): SessionGraphNode => {
    const kind = kinds.get(node.id)!;
    const data: Record<string, unknown> = {
      serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null,
      ...record(node.data),
      ...(kind === "text" ? { nodeType: "text-input" } : kind === "mpw" ? { nodeType: "mpw" } : kind === "textSave" ? { nodeType: "text-save" } : kind === "video" ? { nodeType: "video-generate" } : kind === "falVideo" ? { nodeType: "fal-video" } : kind === "layers" ? { nodeType: SPLIT_DATA_NODE_TYPES["image.layers"] } : kind === "segment" ? { nodeType: SPLIT_DATA_NODE_TYPES["image.segment"] } : kind === "pick" ? { nodeType: PICK_DATA_NODE_TYPE } : {}),
      clientId: node.id, status: "empty", pendingRequestId: null, pendingPhase: null,
    };
    // Reference images live in the app's browser storage, never in the saved graph.
    delete data.referenceImages;
    delete data.partialImageUrl;
    if (kind === "video") videoSessionData(data, graph.edges, node.id, slots);
    if (kind === "falVideo") delete data.video;
    if (kind === "layers" || kind === "segment") delete data.split;
    // A template holds no result: a pick node starts unbound (its criterion, `pickIndex`, is kept) and shows nothing.
    if (kind === "pick") { delete data.pickBinding; data.serverNodeId = null; data.imageUrl = null; }
    return { id: node.id, x: Number(node.position?.x) || 0, y: Number(node.position?.y) || 0, data };
  });
  const edges = graph.edges.map((edge): SessionGraphEdge => {
    const promptSource = isPrompt(kinds.get(edge.source) ?? "image");
    const sourceHandle = edge.sourceHandle === "output" ? promptSource ? "prompt-out" : "source-right" : edge.sourceHandle ?? null;
    const slot = slots.get(edge.id);
    const targetHandle = slot !== undefined ? `img${slot}` : edge.targetHandle === "input" ? promptSource ? "prompt-in" : "target-left" : edge.targetHandle ?? null;
    return { id: edge.id, source: edge.source, target: edge.target, data: { ...record(edge.data), sourceHandle, targetHandle } };
  });
  return { nodes, edges };
}

/** The most targets one run takes (shared/run/schema.ts). */
export const MAX_WORKFLOW_TARGETS = 8;

/**
 * The image nodes a whole-workflow run targets (mode `upstream` runs everything before them, shared ancestors once): every
 * image node whose result no other image node takes, in graph order - the final images, e.g. the ones a video node reads.
 * Empty when the workflow has no image node or more final ones than a run takes.
 */
export function workflowTargets(graph: SessionGraph | TemplateGraph): string[] {
  const images = graph.nodes.filter((node) => workflowNodeKind(node) === "image").map((node) => node.id);
  const imageIds = new Set(images);
  const terminal = images.filter((id) => !graph.edges.some((edge) => edge.source === id && imageIds.has(edge.target)));
  return terminal.length > MAX_WORKFLOW_TARGETS ? [] : terminal;
}

/**
 * The text-input nodes whose text reaches the targets as their prompt: found by walking back from the targets over edges whose
 * source is a prompt node, through MPW nodes (which pass a prompt on) and stopping at an image node (its result is a
 * reference for the target, not its prompt). A prompt node feeding several targets is listed once.
 */
export function promptNodesFeeding(graph: SessionGraph, targets: readonly string[]): string[] {
  const kinds = new Map(graph.nodes.map((node) => [node.id, workflowNodeKind(node)]));
  const found: string[] = [];
  const seen = new Set<string>(targets);
  const queue = [...targets];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of graph.edges) {
      if (edge.target !== current || seen.has(edge.source)) continue;
      const kind = kinds.get(edge.source);
      if (kind !== "text" && kind !== "mpw") continue;
      seen.add(edge.source);
      if (kind === "text") found.push(edge.source);
      else queue.push(edge.source);
    }
  }
  return found;
}

export type PromptReplacement =
  | { ok: true; graph: SessionGraph; nodeId: string; via: "prompt-node" | "target" }
  | { ok: false; code: "WORKFLOW_PROMPT_UNCLEAR"; message: string; candidates: string[] };

/**
 * The graph with `prompt` set as the prompt of the run's targets. With one prompt node feeding them, that node's text
 * is replaced. With none (the older templates, whose generation nodes each carry their own prompt) the single target's own
 * prompt is. With several prompt nodes, or several targets and no prompt node, the choice is not made for the caller: the
 * answer names the candidates. The graph is not changed.
 */
export function withTargetPrompt(graph: SessionGraph, targets: readonly string[], prompt: string): PromptReplacement {
  const feeding = promptNodesFeeding(graph, targets);
  const named = targets.join(", ");
  if (feeding.length > 1) {
    return { ok: false, code: "WORKFLOW_PROMPT_UNCLEAR", candidates: feeding,
      message: `--prompt needs one prompt node feeding the target ${named}; this workflow has ${feeding.length} (${feeding.join(", ")})` };
  }
  if (feeding.length === 0 && targets.length > 1) {
    return { ok: false, code: "WORKFLOW_PROMPT_UNCLEAR", candidates: [...targets],
      message: `--prompt needs one prompt node feeding the targets ${named}; each carries its own prompt, edit them with --edits` };
  }
  const nodeId = feeding[0] ?? targets[0];
  if (nodeId === undefined || !graph.nodes.some((node) => node.id === nodeId)) {
    return { ok: false, code: "WORKFLOW_PROMPT_UNCLEAR", candidates: [], message: `the target ${named} is not a node of this workflow` };
  }
  // A styling node's prompt is composed from its options and photo slots; overwriting it would only make the engine refuse the run as stale.
  const chosen = graph.nodes.find((node) => node.id === nodeId);
  if (chosen && isStylingNodeData(chosen.data)) {
    return { ok: false, code: "WORKFLOW_PROMPT_UNCLEAR", candidates: [nodeId],
      message: `--prompt cannot replace the prompt of the styling node ${nodeId}: its sentence is built from the node's options and photo slots, change those with --edits {"node":"kind:styling","set":{"slots":...,"styling":...}} or in the app` };
  }
  return { ok: true, nodeId, via: feeding.length === 1 ? "prompt-node" : "target",
    graph: { ...graph, nodes: graph.nodes.map((node) => node.id === nodeId ? { ...node, data: { ...node.data, prompt } } : node) } };
}

/** A short description of a template for a listing: its nodes by kind and the lanes of its image and MPW nodes. */
export function describeTemplateGraph(graph: TemplateGraph) {
  const kinds = graph.nodes.map((node) => ({ node, kind: workflowNodeKind(node) }));
  const count = (kind: WorkflowNodeKind) => kinds.filter((entry) => entry.kind === kind).length;
  const text = (value: unknown) => typeof value === "string" && value !== "" ? value : null;
  return {
    nodes: graph.nodes.length,
    promptNodes: count("text"),
    images: kinds.filter((entry) => entry.kind === "image").map(({ node }) => {
      const data = node.data ?? {};
      return { nodeId: node.id, provider: text(data.provider), model: text(data.model ?? data.imageModel), count: typeof data.n === "number" ? data.n : typeof data.count === "number" ? data.count : null };
    }),
    mpw: kinds.filter((entry) => entry.kind === "mpw").map(({ node }) => ({ nodeId: node.id, engine: text(node.data?.mpwEngine), model: text(node.data?.mpwModel) })),
    saveNodes: count("save"),
    targets: workflowTargets(graph),
    // Listed only when there are any, so a template without video keeps the shape it always had. A run never makes these clips.
    ...(count("video") > 0 ? videoListing(kinds.filter((entry) => entry.kind === "video").map(({ node }) => node)) : {}),
    ...(count("falVideo") > 0 ? falVideoListing(kinds.filter((entry) => entry.kind === "falVideo").map(({ node }) => node)) : {}),
    // The split nodes run in the app only, and the plan leaves them out: named so a listing does not hide them.
    // The pick nodes run in the app only as well, and read a split node's result there.
    ...(count("pick") > 0 ? pickListing({ nodes: kinds.filter((entry) => entry.kind === "pick").map(({ node }) => node) }) : {}),
    ...(count("layers") + count("segment") > 0 ? splitListing({ nodes: kinds.filter((entry) => entry.kind === "layers" || entry.kind === "segment").map(({ node }) => node) }) : {}),
  };
}

// ---------------------------------------------------------------------------
// Node edits (S2): parsing, targeting and applying `--set`-style edits on the
// nodes of a saved workflow template. Pure functions only: no network, no
// filesystem, no environment; inputs are never mutated.
// ---------------------------------------------------------------------------

export type PublicNodeKind = "reference" | "generator" | "text" | "mpw" | "save" | "textSave" | "video" | "falVideo" | "layers" | "segment" | "pick" | "styling";
export type EditField = "images" | "size" | "n" | "quality" | "prompt" | "duration" | "resolution" | "aspectRatio" | "imageRole" | "slots" | "styling";

export const PUBLIC_NODE_KINDS: readonly PublicNodeKind[] = ["reference", "generator", "text", "mpw", "save", "textSave", "video", "falVideo", "layers", "segment", "pick", "styling"];

export const EDITABLE_FIELDS: Readonly<Record<PublicNodeKind, readonly EditField[]>> =
  {
    reference: ["images"], generator: ["size", "n", "quality"], text: ["prompt"], mpw: [], save: [], textSave: [],
    // A styling node's prompt is derived (composed from its options and photo slots), so it is never edited as text.
    styling: ["slots", "styling"],
    // The video node's own prompt counts only while no text or MPW node feeds it (editableNodes drops it otherwise).
    video: ["prompt", "duration", "resolution", "aspectRatio", "imageRole"],
    // A fal video node is read-only here: its quote and its confirmation belong to the app.
    falVideo: [],
    // The split nodes are read-only here too: their request is confirmed and sent from the app.
    layers: [], segment: [],
    // A pick node's choice is made in the app, where its result list is shown.
    pick: [],
  };

export const MAX_NODE_EDITS = 16;
export const MAX_EDIT_IMAGES = 6; // an element asset holds 1-6 reference files

const PUBLIC_KIND_OF_KIND: Readonly<Record<WorkflowNodeKind, PublicNodeKind>> =
  { element: "reference", image: "generator", text: "text", mpw: "mpw", save: "save", textSave: "textSave", video: "video", falVideo: "falVideo", layers: "layers", segment: "segment", pick: "pick" };

/** internal -> public: element->reference, image->generator, text->text (styling when the node's data is a styling node's), mpw->mpw, save->save, textSave->textSave, video->video */
export function publicKindOf(kind: WorkflowNodeKind, data?: Record<string, unknown>): PublicNodeKind {
  return kind === "text" && data !== undefined && isStylingNodeData(data) ? "styling" : PUBLIC_KIND_OF_KIND[kind];
}

export interface NodeEditFields {
  images?: string[]; size?: string; n?: number; quality?: string; prompt?: string;
  duration?: number; resolution?: string; aspectRatio?: string; imageRole?: string;
  slots?: StylingSlotsEdit; styling?: StylingOptionsEdit;
}
export interface NodeEdit { node: string; set: NodeEditFields }
export type EditCode = "WORKFLOW_EDIT_INVALID" | "WORKFLOW_EDIT_FIELD_NOT_ALLOWED" | "WORKFLOW_EDIT_NODE_NOT_FOUND"
  | "WORKFLOW_EDIT_AMBIGUOUS" | "WORKFLOW_EDIT_CONFLICT" | "WORKFLOW_TEMPLATE_SHAPE_MISMATCH";
export interface EditFailure { ok: false; code: EditCode; message: string; candidates?: string[] }

const ALL_EDIT_FIELDS = ["images", "size", "n", "prompt", ...VIDEO_EDIT_FIELDS, "quality", "slots", "styling"];
const SIZE_PATTERN = /^[A-Za-z0-9:._x-]+$/;
const IMG_SLOT_PATTERN = /^img([1-9][0-9]*)$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asText = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const asInteger = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) ? value : null);
const asPositiveInteger = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

/**
 * Parses the raw JSON a client sent as its node edits. Each item must be exactly `{ node, set }`; `set` must carry at
 * least one of the known fields with a valid value. The returned edits keep the input order, and each `set` holds only
 * the keys that passed validation. The input is not changed.
 */
export function parseNodeEdits(raw: unknown): { ok: true; edits: NodeEdit[] } | EditFailure {
  const invalid = (message: string): EditFailure => ({ ok: false, code: "WORKFLOW_EDIT_INVALID", message });
  if (!Array.isArray(raw) || raw.length > MAX_NODE_EDITS) {
    return invalid(`node edits must be an array of at most ${MAX_NODE_EDITS} items`);
  }
  const edits: NodeEdit[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return invalid("each edit must be an object with exactly the keys \"node\" and \"set\"");
    const extraKey = Object.keys(item).find((key) => key !== "node" && key !== "set");
    if (extraKey) {
      return invalid(`each edit must have exactly the keys "node" and "set"; found "${extraKey}"`);
    }
    const node = item.node;
    if (typeof node !== "string" || node === "" || node.length > 200) {
      return invalid("each edit's \"node\" must be a non-empty string of at most 200 characters");
    }
    const rawSet = item.set;
    if (!isRecord(rawSet) || Object.keys(rawSet).length === 0) {
      return invalid("each edit's \"set\" must be an object with at least one field");
    }
    const unknownField = Object.keys(rawSet).find((key) => !(ALL_EDIT_FIELDS as readonly string[]).includes(key));
    if (unknownField) {
      return { ok: false, code: "WORKFLOW_EDIT_FIELD_NOT_ALLOWED",
        message: `unknown field "${unknownField}" in "set"; allowed fields: ${ALL_EDIT_FIELDS.join(", ")}` };
    }
    const set: NodeEditFields = {};
    if ("images" in rawSet) {
      const images = rawSet.images;
      const valid = Array.isArray(images) && images.length >= 1 && images.length <= MAX_EDIT_IMAGES
        && images.every((image) => typeof image === "string" && image !== "")
        && new Set(images).size === images.length;
      if (!valid) return invalid(`images must be an array of 1 to ${MAX_EDIT_IMAGES} distinct, non-empty strings`);
      set.images = images as string[];
    }
    if ("size" in rawSet) {
      const size = rawSet.size;
      const valid = typeof size === "string" && size.length >= 1 && size.length <= 40 && SIZE_PATTERN.test(size);
      if (!valid) return invalid("size must be a 1-40 character string matching /^[A-Za-z0-9:._x-]+$/ (e.g. \"grok:3:4:1k\", \"1024x1536\", \"auto\")");
      set.size = size;
    }
    if ("n" in rawSet) {
      const n = rawSet.n;
      if (asInteger(n) === null || (n as number) < 1 || (n as number) > 100) return invalid("n must be an integer between 1 and 100");
      set.n = n as number;
    }
    if ("quality" in rawSet) {
      const quality = rawSet.quality;
      if (typeof quality !== "string" || !QUALITY_VOCABULARY.includes(quality)) return invalid(`quality must be one of: ${QUALITY_VOCABULARY.join(", ")}`);
      set.quality = quality;
    }
    if ("prompt" in rawSet) {
      const prompt = rawSet.prompt;
      if (typeof prompt !== "string" || prompt.trim() === "") return invalid("prompt must be a non-empty string");
      set.prompt = prompt;
    }
    // A styling node's slot names, option keys and values are judged against shared/workflow/styling.ts; a wrong one answers with the right ones.
    for (const [field, parse] of [["slots", parseSlotsEdit], ["styling", parseOptionsEdit]] as const) {
      if (!(field in rawSet)) continue;
      const parsed = parse(rawSet[field]);
      if (parsed.ok === false) return invalid(parsed.message);
      Object.assign(set, { [field]: parsed.value });
    }
    // The video node's settings are judged by the rules the node itself uses (shared/workflow/videoNode.ts).
    const video = videoEditValues(rawSet);
    if (video.ok === false) return invalid(video.message);
    Object.assign(set, video.values);
    edits.push({ node, set });
  }
  return { ok: true, edits };
}

/**
 * Pairs the `GET /api/node-templates/:id/export` graph with the `POST .../instantiate` graph: both carry the same nodes
 * in save order, so index i maps the exported node id to the instantiated one. A different node count, a changed kind at
 * the same index, or a duplicated exported id means the two no longer describe the same template.
 */
export function alignTemplateNodeIds(exported: TemplateGraph, instantiated: TemplateGraph): { ok: true; byTemplateId: Map<string, string> } | EditFailure {
  if (exported.nodes.length !== instantiated.nodes.length) {
    return { ok: false, code: "WORKFLOW_TEMPLATE_SHAPE_MISMATCH",
      message: `exported and instantiated template graphs have different node counts (${exported.nodes.length} vs ${instantiated.nodes.length})` };
  }
  const exportedIds = exported.nodes.map((node) => node.id);
  if (new Set(exportedIds).size !== exportedIds.length) {
    return { ok: false, code: "WORKFLOW_TEMPLATE_SHAPE_MISMATCH", message: "exported template graph has duplicate node ids" };
  }
  const byTemplateId = new Map<string, string>();
  for (let index = 0; index < exported.nodes.length; index += 1) {
    const exportedKind = workflowNodeKind(exported.nodes[index]!);
    const instantiatedKind = workflowNodeKind(instantiated.nodes[index]!);
    if (exportedKind !== instantiatedKind) {
      return { ok: false, code: "WORKFLOW_TEMPLATE_SHAPE_MISMATCH",
        message: `node at index ${index} ("${exportedIds[index]}") changed kind between export and instantiate (${exportedKind} vs ${instantiatedKind})` };
    }
    byTemplateId.set(exportedIds[index]!, instantiated.nodes[index]!.id);
  }
  return { ok: true, byTemplateId };
}

export interface EditableNode {
  node: string; // the id a caller names: the template's own node id (e.g. template-node-3)
  nodeId: string; // the id in the opened session's graph
  kind: PublicNodeKind;
  editable: EditField[]; // a copy of EDITABLE_FIELDS[kind]
  current: Record<string, unknown>;
  label?: string; // an image-load node's `data.kind` role label (garment, model, ...); `kind:<label>` selects by it
}

/**
 * The nodes of an instantiated template a caller may edit, in `source.nodes` order. `node` is the template's own node id
 * (found by reversing the template-id -> instance-id map; the instance id itself when the map has no entry), so callers
 * address nodes by the ids the exported template taught them.
 */
export function editableNodes(source: TemplateGraph, byTemplateId: ReadonlyMap<string, string>): EditableNode[] {
  const templateIdOfInstance = new Map([...byTemplateId].map(([templateId, instanceId]) => [instanceId, templateId] as const));
  const nameOf = (id: string): string => templateIdOfInstance.get(id) ?? id;
  const kinds = new Map(source.nodes.map((node) => [node.id, workflowNodeKind(node)]));
  const nodesById = new Map(source.nodes.map((node) => [node.id, node] as const));
  return source.nodes.map((node) => {
    const data = node.data ?? {};
    const kind = publicKindOf(kinds.get(node.id)!, data);
    const promptFed = source.edges.some((edge) => edge.target === node.id && (edge.targetHandle === "prompt-in" || isPrompt(kinds.get(edge.source) ?? "image")));
    // Edges into this node whose source is a reference (element) or generator (image) node. Slots (`img1`, `img2`, ...)
    // come first in ascending order; the rest keep edge order after them.
    const inputs = source.edges
      .filter((edge) => edge.target === node.id)
      .map((edge, index) => {
        const sourceNode = nodesById.get(edge.source);
        const sourceKind = sourceNode ? kinds.get(sourceNode.id) : undefined;
        if (!sourceNode || (sourceKind !== "element" && sourceKind !== "image")) return null;
        const handle = edge.targetHandle ?? "";
        const slotMatch = IMG_SLOT_PATTERN.exec(handle);
        return { handle, from: nameOf(sourceNode.id), fromKind: publicKindOf(sourceKind!), slot: slotMatch ? Number(slotMatch[1]) : null, index };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      // Infinity - Infinity is NaN, so the comparison is explicit; Array.prototype.sort is stable, so unslotted edges keep their order.
      .sort((a, b) => {
        const left = a.slot ?? Number.POSITIVE_INFINITY, right = b.slot ?? Number.POSITIVE_INFINITY;
        return left === right ? 0 : left < right ? -1 : 1;
      })
      .map(({ handle, from, fromKind }) => ({ handle, from, fromKind }));
    let current: Record<string, unknown>;
    if (kind === "text") {
      current = { prompt: typeof data.prompt === "string" ? data.prompt : "" };
    } else if (kind === "styling") {
      current = stylingCurrent(data);
    } else if (kind === "generator") {
      current = {
        provider: asText(data.provider),
        model: asText(data.model) ?? asText(data.imageModel),
        size: asText(data.size),
        n: asInteger(data.n) ?? asInteger(data.count),
        quality: draftQualityOf(data),
        qualities: generatorQualities(data),
        inputCount: asPositiveInteger(data.inputCount) ?? 1, // U7: the node's img1..imgN slot count
        inputs,
      };
    } else if (kind === "reference") {
      current = {
        hasImage: hasReference(data),
        imageCount: referencePathsOf(data.referencePaths)?.length ?? (typeof data.refCount === "number" && Number.isInteger(data.refCount) && data.refCount >= 0 ? data.refCount : 0),
        elementName: asText(data.elementName),
      };
    } else if (kind === "mpw") {
      current = { engine: asText(data.mpwEngine), model: asText(data.mpwModel) };
    } else if (kind === "falVideo") {
      current = falVideoCurrent(data, promptFed);
    } else if (kind === "video") {
      // Settings are saved with the session, but workflow run never makes the clip: it is run from its node in the app.
      current = videoCurrent(data, promptFed, inputs);
    } else {
      current = {};
    }
    const editable = EDITABLE_FIELDS[kind].filter((field) => !(kind === "video" && field === "prompt" && promptFed)
      && !(kind === "generator" && field === "quality" && generatorQualities(data) === null));
    const label = kind === "reference" ? asText(data.kind) : null;
    return { node: nameOf(node.id), nodeId: node.id, kind, editable: [...editable], current, ...(label ? { label } : {}) };
  });
}

/**
 * One edit target by selector. `kind:<kind>` needs the kind to exist and to be unambiguous (reference nodes are reported
 * as "image-load", the app's name for them); a name that is no public kind selects the image-load nodes labelled that way; anything else is an exact `node` id, with every node id as candidates when
 * nothing matches.
 */
export function resolveEditTarget(nodes: readonly EditableNode[], selector: string): { ok: true; target: EditableNode } | EditFailure {
  if (selector.startsWith("kind:")) {
    const kind = selector.slice("kind:".length);
    const labelled = nodes.filter((node) => node.label === kind);
    const isPublic = (PUBLIC_NODE_KINDS as readonly string[]).includes(kind);
    if (!isPublic && labelled.length === 0) {
      return { ok: false, code: "WORKFLOW_EDIT_INVALID",
        message: `unknown kind selector "${selector}"; possible kinds: ${PUBLIC_NODE_KINDS.join(", ")}` };
    }
    const matches = isPublic ? nodes.filter((node) => node.kind === kind) : labelled;
    if (matches.length === 0) {
      const phrase = kind === "reference" ? "no image-load node" : `no ${kind} node`;
      return { ok: false, code: "WORKFLOW_EDIT_NODE_NOT_FOUND", message: `${phrase} in this workflow` };
    }
    if (matches.length > 1) {
      return { ok: false, code: "WORKFLOW_EDIT_AMBIGUOUS", candidates: matches.map((node) => node.node),
        message: `selector "${selector}" matches ${matches.length} nodes (${matches.map((node) => node.node).join(", ")})` };
    }
    return { ok: true, target: matches[0]! };
  }
  const target = nodes.find((node) => node.node === selector);
  if (!target) {
    return { ok: false, code: "WORKFLOW_EDIT_NODE_NOT_FOUND", candidates: nodes.map((node) => node.node),
      message: `no node named "${selector}" in this workflow` };
  }
  return { ok: true, target };
}

export interface ResolvedEdit { selector: string; node: string; nodeId: string; kind: PublicNodeKind; set: NodeEditFields }

/**
 * Targets every edit in order and checks its fields against what the node's kind allows. Two edits resolving to the same
 * node conflict even when they touch different fields. The input is not changed; the first failure is returned as-is.
 */
export function resolveNodeEdits(nodes: readonly EditableNode[], edits: readonly NodeEdit[]): { ok: true; resolved: ResolvedEdit[] } | EditFailure {
  const claimed = new Map<string, string>();
  const resolved: ResolvedEdit[] = [];
  for (const edit of edits) {
    const target = resolveEditTarget(nodes, edit.node);
    if (target.ok === false) return target;
    const { node, nodeId, kind, editable } = target.target;
    for (const field of Object.keys(edit.set)) {
      if (!(editable as readonly string[]).includes(field)) {
        const allowed = editable;
        return { ok: false, code: "WORKFLOW_EDIT_FIELD_NOT_ALLOWED",
          message: `node "${node}" (${kind}) does not take "${field}"; ${allowed.length > 0 ? `editable fields: ${allowed.join(", ")}` : "read-only"}` };
      }
      const qualities = (target.target.current.qualities ?? []) as readonly string[];
      if (field === "quality" && !qualities.includes(edit.set.quality!)) {
        return { ok: false, code: "WORKFLOW_EDIT_INVALID", message: `node "${node}" takes quality ${qualities.join(", ")}; "${edit.set.quality}" is not one of them` };
      }
    }
    const previous = claimed.get(node);
    if (previous !== undefined) {
      return { ok: false, code: "WORKFLOW_EDIT_CONFLICT", candidates: [node],
        message: `edits "${previous}" and "${edit.node}" both resolve to node "${node}"` };
    }
    claimed.set(node, edit.node);
    resolved.push({ selector: edit.node, node, nodeId, kind, set: { ...edit.set } });
  }
  return { ok: true, resolved };
}

/** The graph with `size`, `n` and `prompt` written onto the edited nodes' data (`images` is never written here). */
export function applyNodeEdits(graph: SessionGraph, resolved: readonly ResolvedEdit[]): SessionGraph {
  const byNodeId = new Map(resolved.map((edit) => [edit.nodeId, edit] as const));
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const edit = byNodeId.get(node.id);
      if (!edit) return node;
      const data = { ...node.data };
      if (edit.set.size !== undefined) data.size = edit.set.size;
      if (edit.set.n !== undefined) data.n = edit.set.n;
      if (edit.set.quality !== undefined) data.workflowDraft = withDraftQuality(data, edit.set.quality);
      if (edit.set.prompt !== undefined) data.prompt = edit.set.prompt;
      for (const [field, key] of VIDEO_EDIT_KEYS) if (edit.set[field] !== undefined) data[key] = edit.set[field];
      if (edit.kind === "styling") return { ...node, data: applyStylingEdit(data, edit.set) };
      return { ...node, data };
    }),
  };
}

export interface AttachedReference { elementId: string; elementName: string; thumbnailUrl: string | null; refCount: number }

/** The graph with a loaded element attached to a reference node: the same fields the app's image-load writes. */
export function attachReference(graph: SessionGraph, nodeId: string, attached: AttachedReference): SessionGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const { referencePaths: _previous, ...data } = node.data;
      return { ...node, data: { ...data, elementId: attached.elementId, elementName: attached.elementName, thumbnailUrl: attached.thumbnailUrl, refCount: attached.refCount, missing: false } };
    }),
  };
}

/** Element nodes found by walking upstream from `target`, stopping at each element node (same walk as collectElementInputs); `reads` widens what counts as one. */
function upstreamElementNodes(graph: SessionGraph, targets: readonly string[], reads: (node: SessionGraphNode) => boolean = (node) => workflowNodeKind(node) === "element"): SessionGraphNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node] as const));
  const found: SessionGraphNode[] = [];
  const seen = new Set<string>(targets);
  const queue = [...targets];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of graph.edges) {
      if (edge.target !== current || seen.has(edge.source)) continue;
      const source = byId.get(edge.source);
      if (!source) continue;
      seen.add(edge.source);
      if (reads(source)) found.push(source);
      else queue.push(edge.source);
    }
  }
  return found;
}

/** True when the reference node `nodeId` (or a styling node, whose photo slots are read the same way) feeds `target` through the upstream walk. */
export function referenceFeedsTarget(graph: SessionGraph, nodeId: string, targets: readonly string[]): boolean {
  return upstreamElementNodes(graph, targets, (node) => workflowNodeKind(node) === "element" || isStylingNodeData(node.data)).some((node) => node.id === nodeId);
}

/** True when the image step reads its prompt from the styling node `stylingId`, straight or through MPW nodes (the engine loads slot photos only into such steps). */
export function stylingFeedsStep(graph: SessionGraph, stylingId: string, stepId: string): boolean {
  const seen = new Set<string>();
  let current = stepId;
  // The engine's own port rule (a text/MPW source or a `prompt-in` handle), not the handle alone.
  const ports = assignInputPorts(
    graph.nodes.map((node) => ({ id: node.id, data: node.data })),
    graph.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, targetHandle: asText(edge.data.targetHandle), toPort: edge.data.toPort, toIndex: edge.data.toIndex })),
  );
  while (!seen.has(current)) {
    seen.add(current);
    const edge = graph.edges.find((entry) => entry.target === current && ports.get(entry.id)?.port === "prompt");
    const source = edge ? graph.nodes.find((node) => node.id === edge.source) : undefined;
    if (!source) return false;
    if (source.id === stylingId) return true;
    if (source.data.nodeType !== "mpw") return false;
    current = source.id;
  }
  return false;
}

/** Element nodes feeding any of `targets` that are not in `filled` and have no image attached, in discovery order. */
export function emptyReferenceNodes(graph: SessionGraph, targets: readonly string[], filled: ReadonlySet<string>): string[] {
  return upstreamElementNodes(graph, targets)
    .filter((node) => !filled.has(node.id) && !hasReference(node.data))
    .map((node) => node.id);
}
