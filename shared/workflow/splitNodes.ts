/**
 * The two split nodes: `image.layers` (Seedream 5.5 layer decomposition through fal) and `image.segment` (the cloud segmenter).
 *
 * Both are app-only: neither is a step of the image run engine, so the planner, the ledger and every plan hash are blind to them.
 * They read one upstream image (`source`) and expose the picked result as a flat library file (`serverNodeId` = its stem,
 * `imageUrl` = `/generated/<file>`), which is how every other node result reaches the nodes downstream. The results themselves
 * live in the runtime field `split` (see runtimeFields.ts) and never in the node's params.
 *
 * The limits below are the decomposition's own and live here once: the server (lib/fal/layers.ts, lib/layersPipeline.ts), the CLI and the
 * renderer import them from this module, so there is no second copy to drift.
 */

export const SPLIT_NODE_TYPES = ["image.layers", "image.segment"] as const;
export type SplitNodeType = (typeof SPLIT_NODE_TYPES)[number];

/** React Flow `node.type` of each split node. */
export const SPLIT_RENDERERS = { "image.layers": "layersNode", "image.segment": "segmentNode" } as const;
/** `data.nodeType` each split node persists (the server stores no renderer). */
export const SPLIT_DATA_NODE_TYPES = { "image.layers": "image-layers", "image.segment": "image-segment" } as const;

export function isSplitNodeType(value: unknown): value is SplitNodeType {
  return value === "image.layers" || value === "image.segment";
}

export interface SplitCanvasNodeShape {
  readonly type?: string | undefined;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
}

/** The split type of a canvas node, from its renderer string first and its persisted `data.nodeType` second; null for any other node. */
export function splitNodeTypeOfCanvasNode(node: SplitCanvasNodeShape): SplitNodeType | null {
  const dataNodeType = node.data?.nodeType;
  if (node.type === SPLIT_RENDERERS["image.layers"] || dataNodeType === SPLIT_DATA_NODE_TYPES["image.layers"]) return "image.layers";
  if (node.type === SPLIT_RENDERERS["image.segment"] || dataNodeType === SPLIT_DATA_NODE_TYPES["image.segment"]) return "image.segment";
  return null;
}

/**
 * The `data` keys each split node keeps as parameters (the same names as its NODE_PARAM_SPECS entry; a test ties the two). The canvas
 * puts generic image-node keys on every node it loads (`prompt: ""`, `model`, `size`), and a split node declares none of them, so
 * the canvas conversion keeps only these: a graph the app saved still passes the strict check an authored workflow gets.
 */
export const SPLIT_PARAM_KEYS: Readonly<Record<SplitNodeType, readonly string[]>> = {
  "image.layers": ["layersPrompt", "layersSize", "maxImages", "textRecognition"],
  "image.segment": [],
};

/**
 * Whether a result item's preview (`split.items[].thumb`) is a reference and not the image itself: a library URL or a file name, at
 * most 512 characters. A graph node's data is limited to 512,000 characters in all (shared/graph/payload.ts), and a data URL per item
 * of a 100-image decomposition would refuse the save of every node in the session.
 */
export const SPLIT_THUMB_MAX_CHARS = 512;
export function isSplitThumbRef(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= SPLIT_THUMB_MAX_CHARS && !/^[a-z][a-z0-9+.-]*:/i.test(value);
}

/**
 * The catalog id of the layer decomposition as the app, the ledger and the library name it. It is not a model a graph step can pick and the
 * fal endpoint behind it is not named here (an endpoint stays on the server, lib/fal/layers.ts); the UI and the server share only this id.
 */
export const LAYERS_MODEL_ID = "seedream-5-5-layers";

/** `auto` keeps the input's size (raised to 1K, reduced to 2K). */
export const LAYERS_SIZES = ["auto", "1K", "1.5K", "2K"] as const;
export type LayersSize = (typeof LAYERS_SIZES)[number];
export const LAYERS_PROMPT_MAX = 2000;
/** `maxImages` counts the base image. */
export const LAYERS_MAX_IMAGES_MIN = 2;
export const LAYERS_MAX_IMAGES_MAX = 100;
export const LAYERS_DEFAULT_MAX_IMAGES = 10;
export const LAYERS_DEFAULT_SIZE: LayersSize = "auto";
export const LAYERS_DEFAULT_TEXT_RECOGNITION = false;

/** Whether a cap of images is one the decomposition takes: a whole number from 2 to 100. */
export const layersMaxImagesValid = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= LAYERS_MAX_IMAGES_MIN && value <= LAYERS_MAX_IMAGES_MAX;

const BBOX = /<bbox>([^<]*)<\/bbox>/g;

/**
 * Why a layer prompt cannot be sent, or null: at most 2000 characters, and every `<bbox>x1 y1 x2 y2</bbox>` is four numbers
 * from 0 to 1000 with x1 < x2 and y1 < y2. The route, the CLI and the workflow check use this one rule, so an authored workflow
 * is refused before any money is spent.
 */
export function layersPromptProblem(prompt: string): "LAYERS_PROMPT_INVALID" | "LAYERS_BBOX_INVALID" | null {
  if (prompt.length > LAYERS_PROMPT_MAX) return "LAYERS_PROMPT_INVALID";
  for (const match of prompt.matchAll(BBOX)) {
    const parts = match[1]!.trim().split(/\s+/).map(Number);
    if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value) || value < 0 || value > 1000) || parts[0]! >= parts[2]! || parts[1]! >= parts[3]!) return "LAYERS_BBOX_INVALID";
  }
  return null;
}
