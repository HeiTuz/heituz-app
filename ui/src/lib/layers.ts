import {
  LAYERS_DEFAULT_MAX_IMAGES, LAYERS_DEFAULT_SIZE, LAYERS_MAX_IMAGES_MAX, LAYERS_MAX_IMAGES_MIN, LAYERS_MODEL_ID, LAYERS_PROMPT_MAX, LAYERS_SIZES,
  type LayersSize,
} from "../../../shared/workflow/splitNodes";
import type { GenerateItem } from "../types";

/** The layer decomposition's options, as a saved layers node holds them. The limits are the decomposition's own (shared/workflow/splitNodes.ts). */
export { LAYERS_DEFAULT_MAX_IMAGES, LAYERS_DEFAULT_SIZE, LAYERS_MAX_IMAGES_MAX, LAYERS_MAX_IMAGES_MIN, LAYERS_PROMPT_MAX, LAYERS_SIZES };
export type { LayersSize };

export type LayersOptions = { prompt: string; size: LayersSize; maxImages: number; textRecognition: boolean };

/** One image of a decomposition as the server answers it: the base image first, then the layers. */
export type LayersImage = {
  filename: string;
  url: string;
  role: "base" | "layer";
  /** 1 for the base image, then 2, 3 ... (the same number the library keeps as the sequence index). */
  index: number;
  zIndex: number;
  name?: string;
  description?: string;
  boundingBox?: { absolute: number[]; normalized: number[] };
  width?: number;
  height?: number;
  /** The server's small picture of it, when there is one. */
  thumb?: string;
};
export type LayersPrice = { unit: string | null; amount: number | null; source?: string; basis?: string; worstCase?: boolean };
export type LayersResponse = {
  requestId: string;
  sequenceId: string;
  source: string;
  count: number;
  capped: boolean;
  maxImages: number;
  size: LayersSize;
  images: LayersImage[];
  estimate?: LayersPrice;
  billed?: LayersPrice;
  elapsed?: number;
};

/**
 * The results as history items, in the order the library keeps them (the base image first). They share the sequence the server stored them
 * under, so the history strip and the sidebar already group them, and each says whether it is the base image or which layer.
 */
export function layersHistoryItems(source: Pick<GenerateItem, "sessionId">, response: LayersResponse, options: Pick<LayersOptions, "prompt" | "textRecognition">): GenerateItem[] {
  const createdAt = Date.now();
  return response.images.map((image): GenerateItem => ({
    image: image.url, url: image.url, thumb: image.thumb ?? image.url, filename: image.filename, mediaType: "image", providerUrl: null,
    prompt: options.prompt || undefined, userPrompt: options.prompt || null, provider: "fal", model: LAYERS_MODEL_ID, format: "png",
    ...(image.width && image.height ? { width: image.width, height: image.height, size: `${image.width}x${image.height}` } : {}),
    requestId: response.requestId, createdAt, sessionId: source.sessionId ?? null,
    sequenceId: response.sequenceId, sequenceIndex: image.index, sequenceTotalRequested: response.count, sequenceTotalReturned: response.count, sequenceStatus: "complete",
    layer: { role: image.role, zIndex: image.zIndex, sourceFilename: response.source, maxImages: response.maxImages, requestedSize: response.size,
      textRecognition: options.textRecognition, ...(image.name ? { name: image.name } : {}), ...(image.description ? { description: image.description } : {}),
      ...(image.boundingBox ? { boundingBox: image.boundingBox } : {}) },
  }));
}

/** Insertion order for a store that puts each new item first: last layer first, so the base image ends up at the front. */
export const inHistoryInsertOrder = <T>(items: readonly T[]): T[] => [...items].reverse();

/** What the user should be told about a failed or interrupted request. Several codes share a message: the text is the panel's, by kind. */
export type LayersErrorKind = "notConfigured" | "prompt" | "bbox" | "size" | "maxImages" | "source" | "format" | "dimensions" | "tooLarge" | "taskFailed"
  | "spendCap" | "noPrice" | "busy" | "canceled" | "doubt" | "other";
const KIND_BY_CODE: Readonly<Record<string, LayersErrorKind>> = {
  FAL_NOT_CONFIGURED: "notConfigured", FAL_AUTH_REJECTED: "notConfigured", FAL_ACCOUNT_LOCKED: "notConfigured", PRODUCT_CREDIT_UNAVAILABLE: "notConfigured",
  LAYERS_PROMPT_INVALID: "prompt", LAYERS_BBOX_INVALID: "bbox", LAYERS_SIZE_INVALID: "size", LAYERS_MAX_IMAGES_INVALID: "maxImages",
  LAYERS_SOURCE_REQUIRED: "source", LAYERS_SOURCE_MISSING: "source", LAYERS_SOURCE_NOT_RASTER: "source", INVALID_FILENAME: "source",
  LAYERS_IMAGE_FORMAT_UNSUPPORTED: "format", LAYERS_SOURCE_DIMENSIONS_UNSUPPORTED: "dimensions", LAYERS_IMAGE_TOO_LARGE: "tooLarge", FAL_REQUEST_TOO_LARGE: "tooLarge",
  FAL_TASK_FAILED: "taskFailed", FAL_START_TIMEOUT: "taskFailed", FAL_INPUT_REJECTED: "taskFailed", FAL_INPUT_UNSUPPORTED: "taskFailed", FAL_CONTENT_POLICY: "taskFailed",
  FAL_SUBMISSION_REJECTED: "taskFailed", FAL_REPEATED_CHARGEABLE_FAILURE: "taskFailed", FAL_RATE_LIMITED: "busy",
  SPEND_CAP_EXCEEDED: "spendCap", SPEND_CAP_INVALID: "spendCap",
  CREDIT_ESTIMATE_UNAVAILABLE: "noPrice", SPEND_ESTIMATE_UNAVAILABLE: "noPrice", TOO_MANY_JOBS: "busy", REQUEST_ID_IN_USE: "busy", GENERATION_CANCELED: "canceled",
  FAL_SUBMISSION_UNKNOWN: "doubt", RUN_STEP_UNCERTAIN: "doubt", JOB_TRACKING_TIMEOUT: "doubt", CANCELED_AFTER_SUBMIT: "doubt",
};
export function layersErrorKind(error: { code?: string | null; outcome?: string | null } | null | undefined): LayersErrorKind {
  if (error?.outcome === "unknown") return "doubt";
  return (error?.code ? KIND_BY_CODE[error.code] : undefined) ?? "other";
}
/** A decomposition read back from the library (after a lost answer was looked up again), in the shape the server answers with. Null when nothing there is one. */
export function layersResponseFromItems(items: readonly GenerateItem[]): LayersResponse | null {
  const first = items[0];
  if (!first?.layer || !first.requestId || !first.sequenceId || items.some((item) => !item.layer || item.sequenceId !== first.sequenceId)) return null;
  const maxImages = first.layer.maxImages ?? items.length;
  return {
    requestId: first.requestId, sequenceId: first.sequenceId, source: first.layer.sourceFilename, count: items.length, capped: items.length >= maxImages, maxImages,
    size: (LAYERS_SIZES as readonly string[]).includes(first.layer.requestedSize ?? "") ? first.layer.requestedSize as LayersSize : LAYERS_DEFAULT_SIZE,
    images: items.map((item, position): LayersImage => ({
      filename: item.filename ?? "", url: item.url ?? item.image, role: item.layer!.role, index: item.sequenceIndex ?? position + 1, zIndex: item.layer!.zIndex,
      ...(item.layer!.name ? { name: item.layer!.name } : {}), ...(item.layer!.description ? { description: item.layer!.description } : {}),
      ...(item.layer!.boundingBox ? { boundingBox: item.layer!.boundingBox } : {}), ...(item.width && item.height ? { width: item.width, height: item.height } : {}), ...(item.thumb ? { thumb: item.thumb } : {}),
    })),
  };
}
