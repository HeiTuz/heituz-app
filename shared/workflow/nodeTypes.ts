import type { PortType } from "./ports.js";
import { PICK_DATA_NODE_TYPE, PICK_RENDERER, isPickCanvasNode } from "./pickNode.js";
import { SPLIT_DATA_NODE_TYPES, SPLIT_RENDERERS, splitNodeTypeOfCanvasNode } from "./splitNodes.js";

/**
 * Node type registry, mapped from what the node canvas really creates:
 * ui/src/lib/workflowPrompt.ts (`workflowRenderer`, `promptNodeKind`) decides the
 * renderers `textNode`, `mpwNode`, `elementReferenceNode`, `imageNode`, `imageSaveNode`, `textSaveNode` and `videoNode`;
 * ui/src/lib/nodePortCatalog.ts defines their handles. Ports here are the
 * *logical* ones: the four visual `target-*` / `source-*` handles of an image node
 * are one logical input / output, and which logical input an image edge feeds
 * (`source` or `refs`) is stored explicitly (see edgePorts.ts).
 */
export const WORKFLOW_NODE_TYPES = ["text.input", "mpw.enhance", "element.reference", "image.generate", "video.generate", "video.fal", "image.save", "text.save", "image.layers", "image.segment", "image.pick"] as const;
export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];

export interface InputPortSpec {
  readonly type: PortType;
  /** True when the port collects any number of edges (ordered by edge `index`). */
  readonly many: boolean;
}
export interface OutputPortSpec {
  readonly type: PortType;
}

export interface NodeTypeSpec {
  readonly type: WorkflowNodeType;
  readonly typeVersion: number;
  /** React Flow `node.type` the canvas renders this node with. */
  readonly renderer: "textNode" | "mpwNode" | "elementReferenceNode" | "imageNode" | "videoNode" | "falVideoNode" | "imageSaveNode" | "textSaveNode" | (typeof SPLIT_RENDERERS)[keyof typeof SPLIT_RENDERERS] | typeof PICK_RENDERER;
  /** `data.nodeType` the canvas persists for non-image nodes; null for image nodes. */
  readonly dataNodeType: "text-input" | "mpw" | "element-reference" | "video-generate" | "fal-video" | "image-save" | "text-save" | (typeof SPLIT_DATA_NODE_TYPES)[keyof typeof SPLIT_DATA_NODE_TYPES] | typeof PICK_DATA_NODE_TYPE | null;
  readonly inputs: Readonly<Record<string, InputPortSpec>>;
  readonly outputs: Readonly<Record<string, OutputPortSpec>>;
}

export const NODE_TYPE_REGISTRY: Readonly<Record<WorkflowNodeType, NodeTypeSpec>> = {
  "text.input": {
    type: "text.input", typeVersion: 1, renderer: "textNode", dataNodeType: "text-input",
    inputs: {},
    outputs: { text: { type: "text" } },
  },
  "mpw.enhance": {
    type: "mpw.enhance", typeVersion: 1, renderer: "mpwNode", dataNodeType: "mpw",
    inputs: {
      prompt: { type: "text", many: false },
      // Images the prompt writer is shown. When any edge is here they replace the image node's own references.
      refs: { type: "image[]", many: true },
    },
    outputs: { text: { type: "text" } },
  },
  "element.reference": {
    type: "element.reference", typeVersion: 1, renderer: "elementReferenceNode", dataNodeType: "element-reference",
    inputs: {},
    outputs: { refs: { type: "image[]" }, notes: { type: "text" } },
  },
  "image.generate": {
    type: "image.generate", typeVersion: 1, renderer: "imageNode", dataNodeType: null,
    inputs: {
      prompt: { type: "text", many: false },
      // The image an edit starts from (the old "first image edge").
      source: { type: "image", many: false },
      // Reference images (the old "remaining image edges" and element references).
      refs: { type: "image[]", many: true },
    },
    // `image` is the single result (the original output); `images` is the whole batch of one run.
    outputs: { image: { type: "image" }, images: { type: "image[]" } },
  },
  // A video node is not a step of the image run engine: it runs through the classic video request path (/api/video/generate),
  // takes the images wired into it as `refs` (ordered by slot; what the first one means is the node's `videoImageRole`) and its
  // `video` output cannot feed an image port. The image run planner never reads it (see lib/engine/runGraph.ts).
  "video.generate": {
    type: "video.generate", typeVersion: 1, renderer: "videoNode", dataNodeType: "video-generate",
    inputs: {
      prompt: { type: "text", many: false },
      refs: { type: "image[]", many: true },
    },
    outputs: { video: { type: "video" } },
  },
  // A fal video node (Grok Video 1.5, Seedance 2.5 or Wan 3.0, the model in falModel) is the same kind of step as a video node: its own request
  // path (a confirmed quote, then /api/video/generate with provider fal), never planned by the image run. Image socket 1 is the first frame, 2 the last.
  "video.fal": {
    type: "video.fal", typeVersion: 1, renderer: "falVideoNode", dataNodeType: "fal-video",
    inputs: {
      prompt: { type: "text", many: false },
      refs: { type: "image[]", many: true },
    },
    outputs: { video: { type: "video" } },
  },
  // A local sink: collects results for export. It makes no request, so it is never planned or priced.
  "image.save": {
    type: "image.save", typeVersion: 1, renderer: "imageSaveNode", dataNodeType: "image-save",
    inputs: { images: { type: "image[]", many: true } },
    outputs: {},
  },
  // A local sink too: shows the sentence an upstream text or MPW node produced and saves it as a file in the browser.
  // It has no output and is never planned or priced, so adding one changes no run plan (the plan names steps, and this makes none).
  "text.save": {
    type: "text.save", typeVersion: 1, renderer: "textSaveNode", dataNodeType: "text-save",
    inputs: { prompt: { type: "text", many: false } },
    outputs: {},
  },
  // The split nodes (shared/workflow/splitNodes.ts) are app-only, like the fal video node: they are not steps of the image run engine
  // (runGraph.ts reads `image.generate` nodes only), so they never enter a plan or a hash. Each reads one upstream image and offers its
  // picked result as a flat library file, which downstream nodes read like any node result. `image` comes first: it is the output an
  // edge leaves from when it names none (fromCanvas.ts). `images` is the whole result list and, like a generation batch, feeds save nodes only.
  "image.layers": {
    type: "image.layers", typeVersion: 1, renderer: SPLIT_RENDERERS["image.layers"], dataNodeType: SPLIT_DATA_NODE_TYPES["image.layers"],
    inputs: { source: { type: "image", many: false } },
    outputs: { image: { type: "image" }, images: { type: "image[]" } },
  },
  "image.segment": {
    type: "image.segment", typeVersion: 1, renderer: SPLIT_RENDERERS["image.segment"], dataNodeType: SPLIT_DATA_NODE_TYPES["image.segment"],
    inputs: { source: { type: "image", many: false } },
    outputs: { image: { type: "image" }, images: { type: "image[]" } },
  },
  // The pick node (shared/workflow/pickNode.ts) is app-only like the split nodes it reads: one split node's `images` list in, one flat
  // library file out (its `image`). It is no step of the image run engine, so a plan, a hash and the ledger are blind to it; a consumer's
  // hash sees only the bytes of the file it hands on.
  "image.pick": {
    type: "image.pick", typeVersion: 1, renderer: PICK_RENDERER, dataNodeType: PICK_DATA_NODE_TYPE,
    inputs: { images: { type: "image[]", many: false } },
    outputs: { image: { type: "image" } },
  },
};

export function isWorkflowNodeType(value: unknown): value is WorkflowNodeType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(NODE_TYPE_REGISTRY, value);
}

export interface CanvasNodeShape {
  readonly type?: string | undefined;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Registry type of a canvas node. Same precedence as `workflowRenderer`: the
 * renderer string wins, then the persisted `data.nodeType` (the server stores no
 * renderer), and anything else is an image node.
 */
export function workflowTypeOfCanvasNode(node: CanvasNodeShape): WorkflowNodeType {
  const dataNodeType = node.data?.nodeType;
  if (node.type === "videoNode" || dataNodeType === "video-generate") return "video.generate";
  if (node.type === "falVideoNode" || dataNodeType === "fal-video") return "video.fal";
  if (node.type === "imageSaveNode" || dataNodeType === "image-save") return "image.save";
  if (node.type === "textSaveNode" || dataNodeType === "text-save") return "text.save";
  if (node.type === "videoNode" || dataNodeType === "video-generate") return "video.generate";
  if (node.type === "mpwNode" || dataNodeType === "mpw") return "mpw.enhance";
  if (node.type === "textNode" || node.type === "prompt" || dataNodeType === "text-input" || node.data?.kind === "prompt") {
    return "text.input";
  }
  if (node.type === "elementReferenceNode" || dataNodeType === "element-reference") return "element.reference";
  // Before the default: a split node carries no image-node data of its own, so it would otherwise read as a generation node.
  const split = splitNodeTypeOfCanvasNode(node);
  if (split !== null) return split;
  if (isPickCanvasNode(node)) return "image.pick";
  return "image.generate";
}
