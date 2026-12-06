import { LAYERS_DEFAULT_MAX_IMAGES, LAYERS_DEFAULT_SIZE, LAYERS_DEFAULT_TEXT_RECOGNITION, LAYERS_MAX_IMAGES_MAX, LAYERS_MAX_IMAGES_MIN, LAYERS_SIZES, isSplitThumbRef, splitNodeTypeOfCanvasNode } from "../../../shared/workflow/splitNodes";
import { generatedSourceFilename } from "./generatedSource";
import { getIncomingImageEdges } from "./nodeGraph";
import { type LayersImage, type LayersOptions, type LayersSize } from "./layers";
import { groupSegments, type SegmentItem } from "./segments";
import type { GraphEdge, GraphNode, ImageNodeData } from "../store/storeTypes";

/**
 * What a split node (layers or segment) keeps: the request it made, the files that came back and the one it hands downstream.
 *
 * All of it lives in the node's runtime field `split` (shared/workflow/runtimeFields.ts): never in its params, never in the pending
 * fields an image node uses (`pendingRequestId`, `recoveryRequestId`, `ledgerHold`), because the image-node recovery would then read
 * a layers request of the ledger as the node's own image. The current output is one flat library file: `serverNodeId` is its stem and
 * `imageUrl` its `/generated/` URL, together or both null (`splitOutputOf`), which is how every node result reaches the nodes after it.
 */

export type SplitEngine = "kie-layers" | "cloud-segment";
export type SplitRunState = "idle" | "submitting" | "running" | "ready" | "failed" | "doubt" | "signedOut";
export type SplitItemRole = "base" | "layer" | "segment";

export interface SplitItem {
  readonly filename: string;
  readonly url: string;
  readonly role: SplitItemRole;
  readonly index: number;
  readonly zIndex?: number;
  readonly name?: string;
  /** A reference to the small picture (a library URL or a file name), never the picture itself: the node's data has a size limit. */
  readonly thumb?: string;
}

export interface SplitPrice { readonly amount: number | null; readonly unit: string | null }

/** The options the request was made with (a snapshot: the node's own settings may have changed since). */
export interface SplitOptions { readonly prompt: string; readonly size: LayersSize; readonly maxImages: number; readonly textRecognition: boolean }

export interface SplitNodeState {
  readonly engine: SplitEngine;
  readonly state: SplitRunState;
  /** The layers request, recorded and saved before it is sent. A request in doubt is only ever looked up again under this id. */
  readonly requestId: string | null;
  /** The upstream file the request was made for; compared with the upstream file now, to say the result is out of date. */
  readonly source: { readonly filename: string } | null;
  readonly sourceHash?: string;
  readonly options?: SplitOptions;
  readonly estimate?: SplitPrice;
  readonly billed?: SplitPrice;
  readonly capped?: boolean;
  readonly code?: string | null;
  readonly items: readonly SplitItem[];
  /** The file handed downstream, by its flat library file name. */
  readonly pick: { readonly filename: string } | null;
}

const STATES: ReadonlySet<string> = new Set(["idle", "submitting", "running", "ready", "failed", "doubt", "signedOut"]);
const HASH = /^[0-9a-f]{64}$/;
const ROLES: ReadonlySet<string> = new Set(["base", "layer", "segment"]);

/** The URL of a library file: each path part encoded, the way the server writes it. */
export const generatedUrlOf = (filename: string): string => `/generated/${filename.split("/").map(encodeURIComponent).join("/")}`;
/** A flat library file name: one path part, no escape. Only such a file can be a node's output (its stem is the node's id for downstream nodes). */
export const isFlatLibraryFile = (filename: string): boolean => filename !== "" && !/[\\/\0?#]/.test(filename) && filename !== "." && filename !== "..";
const stemOf = (filename: string): string => filename.replace(/\.[^.]+$/, "");

/**
 * A cut-out of the segmenter as the library lists it: `segments/<sha-256 of the source>/<n>.png`. It is a file in a folder, not a flat library file, so it can
 * be shown and saved but never be a node's output: its stem has a `/`, which the nodes after it cannot read. Picking one copies it to a flat file first.
 */
const SEGMENT_CUT = /^segments\/([0-9a-f]{64})\/(\d+)\.png$/;
export const isSegmentCutFile = (filename: string): boolean => SEGMENT_CUT.test(filename);
/** The flat copy of a cut-out has a name nothing else has: its source's hash and its index (the server's `promotedSegmentName`). */
const PROMOTED_SEGMENT = /^seg_([0-9a-f]{64})_(\d+)\.png$/;
export const promotedSegmentNameOf = (hash: string, index: number): string => `seg_${hash}_${index}.png`;

export const emptySplit = (engine: SplitEngine): SplitNodeState => ({ engine, state: "idle", requestId: null, source: null, items: [], pick: null });

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const price = (value: unknown): SplitPrice | undefined => {
  const entry = value as { amount?: unknown; unit?: unknown } | null | undefined;
  if (!entry || typeof entry !== "object") return undefined;
  return { amount: typeof entry.amount === "number" && Number.isFinite(entry.amount) ? entry.amount : null, unit: typeof entry.unit === "string" ? entry.unit : null };
};

function itemOf(value: unknown): SplitItem | null {
  const entry = value as Record<string, unknown> | null;
  if (!entry || typeof entry !== "object") return null;
  const filename = text(entry.filename), role = entry.role;
  if (!filename || typeof role !== "string" || !ROLES.has(role)) return null;
  // A cut-out is listed by its folder path, every other file by its flat name; each kind is only valid as itself.
  if (role === "segment" ? !isSegmentCutFile(filename) : !isFlatLibraryFile(filename)) return null;
  return {
    filename, url: generatedUrlOf(filename), role: role as SplitItemRole, index: typeof entry.index === "number" && Number.isInteger(entry.index) ? entry.index : 0,
    ...(typeof entry.zIndex === "number" && Number.isFinite(entry.zIndex) ? { zIndex: entry.zIndex } : {}),
    ...(text(entry.name) ? { name: String(entry.name) } : {}), ...(isSplitThumbRef(entry.thumb) ? { thumb: entry.thumb } : {}),
  };
}

/**
 * A node's split state as a page reads it: a saved graph is data from disk, so what does not have the shape is dropped (an item with no
 * flat file name) and an unknown state reads as idle. A pick that is not among the items is dropped too.
 */
export function splitStateOf(data: Pick<ImageNodeData, "split"> | undefined, engine: SplitEngine = "kie-layers"): SplitNodeState {
  const raw = data?.split as unknown as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object") return emptySplit(engine);
  const items = (Array.isArray(raw.items) ? raw.items : []).map(itemOf).filter((item): item is SplitItem => item !== null);
  const picked = (raw.pick as { filename?: unknown } | null | undefined)?.filename;
  const options = raw.options as Record<string, unknown> | undefined;
  const source = (raw.source as { filename?: unknown } | null | undefined)?.filename;
  const sourceHash = typeof raw.sourceHash === "string" && HASH.test(raw.sourceHash) ? raw.sourceHash : segmentHashOfItems(items);
  const split: SplitNodeState = {
    engine: raw.engine === "cloud-segment" || raw.engine === "kie-layers" ? raw.engine : engine,
    state: typeof raw.state === "string" && STATES.has(raw.state) ? raw.state as SplitRunState : "idle",
    requestId: text(raw.requestId), source: text(source) ? { filename: String(source) } : null,
    ...(sourceHash ? { sourceHash } : {}),
    ...(options && typeof options === "object" ? { options: {
      prompt: typeof options.prompt === "string" ? options.prompt : "", size: (LAYERS_SIZES as readonly unknown[]).includes(options.size) ? options.size as LayersSize : LAYERS_DEFAULT_SIZE,
      maxImages: typeof options.maxImages === "number" ? options.maxImages : LAYERS_DEFAULT_MAX_IMAGES, textRecognition: options.textRecognition === true } } : {}),
    ...(price(raw.estimate) ? { estimate: price(raw.estimate)! } : {}), ...(price(raw.billed) ? { billed: price(raw.billed)! } : {}),
    ...(typeof raw.capped === "boolean" ? { capped: raw.capped } : {}), ...("code" in raw ? { code: text(raw.code) } : {}),
    items, pick: null,
  };
  return typeof picked === "string" && pickIsAvailable(split, picked) ? { ...split, pick: { filename: picked } } : split;
}

/** The hash the cut-outs of a result were made under (their folder's name); null for a result that has none. */
export function segmentHashOfItems(items: readonly Pick<SplitItem, "filename">[]): string | null {
  for (const item of items) { const hash = SEGMENT_CUT.exec(item.filename)?.[1]; if (hash) return hash; }
  return null;
}

/**
 * Whether a file name can be the pick of this result. A layers result is picked among its own files. A segment result is picked by the flat copy of one of its
 * cut-outs, which is not among its files (they are in a folder): the name made of the result's hash and a cut-out's index.
 */
export function pickIsAvailable(split: Pick<SplitNodeState, "engine" | "items" | "sourceHash">, filename: string): boolean {
  if (split.items.some((item) => item.filename === filename)) return true;
  const promoted = split.engine === "cloud-segment" ? PROMOTED_SEGMENT.exec(filename) : null;
  return promoted !== null && split.sourceHash === promoted[1] && split.items.some((item) => item.role === "segment" && String(item.index) === promoted[2]);
}

/** The request is open: sent, or about to be, and not yet answered. */
export const splitInFlight = (split: Pick<SplitNodeState, "state">): boolean => split.state === "submitting" || split.state === "running";

/** What a layer decomposition hands downstream when nothing was picked: its base image. A segment node has no default (a pick is an explicit step). */
export function defaultPickOf(engine: SplitEngine, items: readonly SplitItem[]): { filename: string } | null {
  if (engine !== "kie-layers") return null;
  const base = items.find((item) => item.role === "base") ?? items[0];
  return base ? { filename: base.filename } : null;
}

/** The pick, or the default when the pick is not among the items (a new result does not have the old file). */
export function reconciledPick(split: Pick<SplitNodeState, "engine" | "items" | "pick" | "sourceHash">): { filename: string } | null {
  if (split.pick && pickIsAvailable(split, split.pick.filename)) return split.pick;
  return defaultPickOf(split.engine, split.items);
}

/** The output a node shows and hands on: the picked file's stem and URL, together; both null when nothing is picked. */
export function splitOutputOf(split: Pick<SplitNodeState, "engine" | "items" | "pick" | "sourceHash">): { serverNodeId: string | null; imageUrl: string | null } {
  const filename = split.pick?.filename;
  if (!filename || !isFlatLibraryFile(filename) || !pickIsAvailable(split, filename)) return { serverNodeId: null, imageUrl: null };
  return { serverNodeId: stemOf(filename), imageUrl: generatedUrlOf(filename) };
}

/**
 * The node's status as the rest of the canvas reads it: working while the request is open, a result shown when it has one. A segment result is a list of
 * cut-outs that hands nothing on until one is picked, and is a result all the same.
 */
export function splitStatusOf(split: Pick<SplitNodeState, "engine" | "state" | "items">, hasOutput: boolean): ImageNodeData["status"] {
  if (split.state === "submitting" || split.state === "running") return "pending";
  // A segmentation that found nothing is a result all the same ("no cut-outs found"), so it is not an error; a layers result with no files is.
  if (hasOutput || (split.state === "ready" && (split.items.length > 0 || split.engine === "cloud-segment"))) return "ready";
  return split.state === "idle" ? "empty" : "error";
}

/**
 * The status a split node is saved with while it is working (`pending`): a request under way is not carried over a reload as `pending`, so the node
 * is saved as the word that goes with what it holds - a result (or its output) is `ready`, nothing is `empty` - and `split.state` keeps the request.
 * A node that is not working has its own status (`splitStatusOf`).
 */
export function savedSplitStatus(split: Pick<SplitNodeState, "engine" | "state" | "items">, hasOutput: boolean): ImageNodeData["status"] {
  if (!splitInFlight(split)) return splitStatusOf(split, hasOutput);
  return hasOutput || split.items.length > 0 ? "ready" : "empty";
}

/** The options a layers node is set to: its own parameters, each held to the limits the task has. */
export function layersOptionsOfNode(data: Pick<ImageNodeData, "layersPrompt" | "layersSize" | "maxImages" | "textRecognition">): LayersOptions {
  return {
    prompt: typeof data.layersPrompt === "string" ? data.layersPrompt : "",
    size: (LAYERS_SIZES as readonly unknown[]).includes(data.layersSize) ? data.layersSize as LayersSize : LAYERS_DEFAULT_SIZE,
    maxImages: typeof data.maxImages === "number" && Number.isInteger(data.maxImages) && data.maxImages >= LAYERS_MAX_IMAGES_MIN && data.maxImages <= LAYERS_MAX_IMAGES_MAX ? data.maxImages : LAYERS_DEFAULT_MAX_IMAGES,
    textRecognition: typeof data.textRecognition === "boolean" ? data.textRecognition : LAYERS_DEFAULT_TEXT_RECOGNITION,
  };
}

export type SplitSourceFailure = "noSource" | "sourceEmpty" | "sourceUnsupported";
export type SplitSource = { ok: true; filename: string; nodeId: string } | { ok: false; reason: SplitSourceFailure };

/**
 * The one picture a split node reads: the image wired into it, as the node upstream shows it now. The server reads the library file itself,
 * so what is needed is its name; an image that is not stored in the library yet, a video or a drawing is no source.
 */
export function splitSourceOf(nodes: GraphNode[], edges: GraphEdge[], id: string): SplitSource {
  const edge = getIncomingImageEdges(nodes, edges, id)[0];
  const upstream = edge ? nodes.find((node) => node.id === edge.source) : undefined;
  if (!edge || !upstream) return { ok: false, reason: "noSource" };
  if (!upstream.data.imageUrl) return { ok: false, reason: "sourceEmpty" };
  const filename = generatedSourceFilename(upstream.data.imageUrl);
  return filename ? { ok: true, filename, nodeId: upstream.id } : { ok: false, reason: "sourceUnsupported" };
}

/**
 * The result was made from another picture than the one wired in now (the upstream node was run again, or another one was wired). An empty result counts too:
 * a segmentation that found nothing is a result of its picture, and another picture is a reason to run it again.
 */
export function splitIsStale(split: Pick<SplitNodeState, "source">, source: SplitSource): boolean {
  return split.source !== null && source.ok === true && source.filename !== split.source.filename;
}

/** The items of a layers answer, in the order the server lists them (the base image first). */
export function splitItemsOfLayers(images: readonly LayersImage[]): SplitItem[] {
  return images.filter((image) => isFlatLibraryFile(image.filename)).map((image) => ({
    filename: image.filename, url: generatedUrlOf(image.filename), role: image.role, index: image.index, zIndex: image.zIndex,
    ...(image.name ? { name: image.name } : {}), ...(isSplitThumbRef(image.thumb) ? { thumb: image.thumb } : {}),
  }));
}

export const isLayersNodeLike = (node: { type?: string | undefined; data?: Record<string, unknown> | undefined } | undefined): boolean =>
  node !== undefined && splitNodeTypeOfCanvasNode(node) === "image.layers";

export const isSegmentNodeLike = (node: { type?: string | undefined; data?: Record<string, unknown> | undefined } | undefined): boolean =>
  node !== undefined && splitNodeTypeOfCanvasNode(node) === "image.segment";

/**
 * The cut-outs of a segment answer a node keeps: the ones the segments panel shows (a speck under a fifth of a percent of the picture is left out), grouped
 * by name as the panel groups them. Only a cut-out in the library's own folder is kept.
 */
export function splitItemsOfSegments(items: readonly SegmentItem[]): SplitItem[] {
  return groupSegments(items).flatMap((group) => group.segments).filter((item) => isSegmentCutFile(item.file)).map((item) => ({
    filename: item.file, url: generatedUrlOf(item.file), role: "segment" as const, index: item.index, ...(item.name ? { name: item.name } : {}),
  }));
}
