/**
 * The pick node, `image.pick`: the third app-only image node. It reads the `images` list of one split node (`image.layers` or
 * `image.segment`) and hands exactly one of its results downstream as a flat library file, the same shape a split node's own
 * picked result has (`serverNodeId` = the file's stem, `imageUrl` = `/generated/<file>`, together or both null). Every reader of such a
 * result (the engine's source and refs, the prompt writer's refs, a video node, a save node, the CLI) therefore reads it unchanged.
 *
 * Two things decide the output, and they are kept apart on purpose:
 *
 *  - `params.pickIndex`: the portable intent, a number that names `split.items[].index` of the upstream result (1 = the base image of
 *    a layer decomposition, 2.. the layers; a segment's own number). It travels with templates and exports.
 *  - runtime `pickBinding`: the file that was actually chosen, and the request the upstream result belonged to when it was chosen. It
 *    is a run fact, like `split`, and never leaves the saved graph (shared/workflow/runtimeFields.ts).
 *
 * The output is a file only while the two still agree with the upstream result as it is now (`resolvePick`). When they do not - the
 * upstream node ran again, was rewired, or the pick was copied - the output is empty and the state says why. It is never filled in
 * with another file by itself: the only things that move a pick to another file are the user's explicit choice and its undo and redo.
 *
 * This module is pure and imports splitNodes only. The UI derives the output with `resolvePick`; the server's planner and the CLI
 * check the stored output with `savedPickOutput` (the same function) and refuse before any spend when they disagree.
 */
import { isSplitNodeType, splitNodeTypeOfCanvasNode, type SplitNodeType } from "./splitNodes.js";

export const PICK_NODE_TYPE = "image.pick" as const;
/** React Flow `node.type` of the pick node. */
export const PICK_RENDERER = "pickNode" as const;
/** `data.nodeType` the pick node persists (the server stores no renderer). */
export const PICK_DATA_NODE_TYPE = "image-pick" as const;
/** The `data` keys the pick node keeps as parameters (the same names as its NODE_PARAM_SPECS entry; a test ties the two). */
export const PICK_PARAM_KEYS: readonly string[] = ["pickIndex"];

export function isPickNodeType(value: unknown): value is typeof PICK_NODE_TYPE {
  return value === PICK_NODE_TYPE;
}

/** A node that is derived from a split node's result and is never a step of the image run engine: a split node or a pick node. */
export function isDerivedImageNodeType(value: unknown): boolean {
  return isSplitNodeType(value) || isPickNodeType(value);
}

export interface PickCanvasNodeShape {
  readonly type?: string | undefined;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
}

/** Whether a canvas node is a pick node, from its renderer string or its persisted `data.nodeType`. */
export function isPickCanvasNode(node: PickCanvasNodeShape): boolean {
  return node.type === PICK_RENDERER || node.data?.nodeType === PICK_DATA_NODE_TYPE;
}

/** What the upstream result lists and what a pick node can choose of it. */
export type PickUpstreamState = "idle" | "submitting" | "running" | "ready" | "failed" | "doubt" | "signedOut";
const UPSTREAM_STATES: ReadonlySet<string> = new Set(["idle", "submitting", "running", "ready", "failed", "doubt", "signedOut"]);

export interface PickCandidate {
  /** `split.items[].index`: what `params.pickIndex` names. */
  readonly index: number;
  readonly role: "base" | "layer" | "segment";
  /** The item's file as the result lists it (a cut-out is in a folder: `segments/<hash>/<n>.png`). */
  readonly filename: string;
  /** The flat library file this item hands downstream (a layer is its own file; a cut-out is its promoted copy `seg_<hash>_<n>.png`). */
  readonly file: string;
}

export interface PickUpstream {
  readonly nodeId: string;
  readonly type: SplitNodeType;
  readonly state: PickUpstreamState;
  /** The request the result belongs to; null when the node has none (a failed or never-run layers node, every segment result). */
  readonly requestId: string | null;
  readonly candidates: readonly PickCandidate[];
}

export interface PickBinding {
  readonly filename: string;
  /** The upstream request id at the time of the choice, only when the upstream result was ready then. */
  readonly requestId: string | null;
}

const HEX64 = /^[0-9a-f]{64}$/;
const SEGMENT_CUT = /^segments\/([0-9a-f]{64})\/(\d+)\.png$/;

/** A flat library file name: one path part, no escape. Only such a file can be a node's output (its stem is the node's id for downstream nodes). */
export function isFlatPickFile(filename: unknown): filename is string {
  return typeof filename === "string" && filename !== "" && !/[\\/\0?#]/.test(filename) && filename !== "." && filename !== "..";
}

const stemOf = (filename: string): string => filename.replace(/\.[^.]+$/, "");
const urlOf = (filename: string): string => `/generated/${filename.split("/").map(encodeURIComponent).join("/")}`;
const isIndex = (value: unknown, min: number): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= min;
const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);

/** The stored `pickIndex` as a page reads it (a saved graph is data from disk): a non-negative safe integer, else null. */
export function pickIndexOf(data: Readonly<Record<string, unknown>> | undefined): number | null {
  const value = data?.pickIndex;
  return isIndex(value, 0) ? value : null;
}

/** The stored `pickBinding` as a page reads it: a flat file name and a request id (string or null), else null. */
export function pickBindingOf(data: Readonly<Record<string, unknown>> | undefined): PickBinding | null {
  const raw = record(data?.pickBinding);
  if (!raw || !isFlatPickFile(raw.filename)) return null;
  const requestId = raw.requestId;
  if (requestId === null) return { filename: raw.filename, requestId: null };
  return typeof requestId === "string" && requestId !== "" ? { filename: raw.filename, requestId } : null;
}

function layerCandidates(items: readonly unknown[]): PickCandidate[] {
  const found: PickCandidate[] = [];
  for (const raw of items) {
    const item = record(raw);
    if (!item || (item.role !== "base" && item.role !== "layer") || !isFlatPickFile(item.filename) || !isIndex(item.index, 1)) continue;
    found.push({ index: item.index, role: item.role, filename: item.filename, file: item.filename });
  }
  return found;
}

function segmentCandidates(items: readonly unknown[], sourceHash: unknown): PickCandidate[] {
  const cuts: Array<{ index: number; filename: string; hash: string }> = [];
  for (const raw of items) {
    const item = record(raw);
    if (!item || item.role !== "segment" || typeof item.filename !== "string" || !isIndex(item.index, 0)) continue;
    const hash = SEGMENT_CUT.exec(item.filename)?.[1];
    if (hash) cuts.push({ index: item.index, filename: item.filename, hash });
  }
  // The hash the cut-outs were made under: the result's own, else the folder of the first cut-out. A cut-out of another folder is not a candidate.
  const hash = typeof sourceHash === "string" && HEX64.test(sourceHash) ? sourceHash : cuts[0]?.hash;
  return cuts.filter((cut) => cut.hash === hash).map((cut) => ({
    index: cut.index, role: "segment" as const, filename: cut.filename, file: `seg_${hash}_${cut.index}.png`,
  }));
}

/**
 * The upstream a pick node reads, from a split node's raw `split` field. The same item rules as the page's `splitStateOf` (ui/src/lib/splitNode.ts):
 * an item that has not the shape is dropped, an unknown state reads as idle, an index that appears twice keeps its first item.
 */
export function pickUpstreamFromSplit(nodeId: string, type: SplitNodeType, rawSplit: unknown): PickUpstream {
  const split = record(rawSplit);
  const items = split && Array.isArray(split.items) ? split.items as unknown[] : [];
  const listed = type === "image.layers" ? layerCandidates(items) : segmentCandidates(items, split?.sourceHash);
  const seen = new Set<number>();
  const candidates = listed.filter((candidate) => (seen.has(candidate.index) ? false : (seen.add(candidate.index), true)));
  const state = typeof split?.state === "string" && UPSTREAM_STATES.has(split.state) ? split.state as PickUpstreamState : "idle";
  const requestId = typeof split?.requestId === "string" && split.requestId !== "" ? split.requestId : null;
  return { nodeId, type, state, requestId, candidates };
}

export interface PickCanvasEdgeShape {
  readonly source: string;
  readonly target: string;
  readonly sourceHandle?: string | null | undefined;
}

/**
 * The id of the node a pick node reads on the canvas: the source of its one incoming edge, when that edge leaves a node's `images-out` handle. Any other
 * wiring (no edge, two edges, another handle) is none. Whether that node is a split node is `pickUpstreamOfCanvas`'s question.
 */
export function pickIncomingOfCanvas(edges: readonly PickCanvasEdgeShape[], pickId: string): string | null {
  const incoming = edges.filter((edge) => edge.target === pickId);
  return incoming.length === 1 && incoming[0]!.sourceHandle === "images-out" ? incoming[0]!.source : null;
}

/**
 * The upstream of a pick node on the canvas: its one incoming edge, when it comes from a split node's `images-out` handle. Any other
 * wiring (no edge, two edges, another node, another handle) is no upstream.
 */
export function pickUpstreamOfCanvas(
  nodes: ReadonlyArray<PickCanvasNodeShape & { readonly id: string }>, edges: readonly PickCanvasEdgeShape[], pickId: string,
): PickUpstream | null {
  const sourceId = pickIncomingOfCanvas(edges, pickId);
  const source = sourceId === null ? undefined : nodes.find((node) => node.id === sourceId);
  const type = source ? splitNodeTypeOfCanvasNode(source) : null;
  return source && type ? pickUpstreamFromSplit(source.id, type, source.data?.split) : null;
}

export interface PickWorkflowShape {
  readonly nodes: ReadonlyArray<{ readonly id: string; readonly type: string }>;
  readonly edges: ReadonlyArray<{ readonly from: { readonly node: string; readonly port: string }; readonly to: { readonly node: string; readonly port: string } }>;
}

/** The same rule over a logical workflow: the one incoming edge from a split node's `images` port. `dataOf` is the saved graph's node data. */
export function pickUpstreamOfWorkflow(
  workflow: PickWorkflowShape, dataOf: (nodeId: string) => Readonly<Record<string, unknown>> | undefined, pickId: string,
): PickUpstream | null {
  const incoming = workflow.edges.filter((edge) => edge.to.node === pickId);
  if (incoming.length !== 1 || incoming[0]!.from.port !== "images") return null;
  const source = workflow.nodes.find((node) => node.id === incoming[0]!.from.node);
  if (!source || !isSplitNodeType(source.type)) return null;
  return pickUpstreamFromSplit(source.id, source.type, dataOf(source.id)?.split);
}

export type PickState = "noSource" | "noResult" | "ready" | "stale" | "unpicked" | "indexMissing" | "unbound";

export interface PickResolution {
  readonly state: PickState;
  readonly candidates: readonly PickCandidate[];
  /** The item `pickIndex` names in the upstream result, or null. */
  readonly criterion: PickCandidate | null;
  /** The flat library file the pick hands downstream: set only in state `ready`. */
  readonly file: string | null;
}

/**
 * The one judgement of a pick node. The first row that holds decides:
 *
 *   no upstream                                      noSource
 *   upstream lists no candidate                      noResult
 *   binding, criterion item has the binding's file,
 *     and the request ids agree                      ready     (the output is that file)
 *   binding, anything else                           stale
 *   no binding, no pickIndex                         unpicked
 *   no binding, no item at pickIndex                 indexMissing
 *   no binding, an item at pickIndex                 unbound
 *
 * The request ids agree unless the upstream result is ready and both sides name a request and the names differ: while the upstream is
 * running again (its old items still listed) or failed (its request id gone), the old result is still the one the pick was made from.
 * An output is therefore always a file of the upstream result as it is now, and never a guess.
 */
export function resolvePick(upstream: PickUpstream | null, pickIndex: number | null, binding: PickBinding | null): PickResolution {
  if (!upstream) return { state: "noSource", candidates: [], criterion: null, file: null };
  const { candidates } = upstream;
  const criterion = pickIndex === null ? null : candidates.find((candidate) => candidate.index === pickIndex) ?? null;
  const done = (state: PickState, file: string | null = null): PickResolution => ({ state, candidates, criterion, file });
  if (candidates.length === 0) return done("noResult");
  if (binding) {
    const requestOk = !(upstream.state === "ready" && upstream.requestId !== null && binding.requestId !== null) || upstream.requestId === binding.requestId;
    return criterion && criterion.file === binding.filename && requestOk ? done("ready", binding.filename) : done("stale");
  }
  if (pickIndex === null) return done("unpicked");
  return criterion ? done("unbound") : done("indexMissing");
}

/** The output fields a ready pick node shows and hands on. */
export function pickOutputOf(file: string): { serverNodeId: string; imageUrl: string } {
  return { serverNodeId: stemOf(file), imageUrl: urlOf(file) };
}

/** The binding made by choosing `candidate` now: its file, and the upstream request when the upstream result is ready. */
export function bindingFor(upstream: PickUpstream, candidate: PickCandidate): PickBinding {
  return { filename: candidate.file, requestId: upstream.state === "ready" ? upstream.requestId : null };
}

export type SavedPickOutput =
  | { readonly ok: true; readonly filename: string; readonly url: string }
  | { readonly ok: false; readonly reason: PickState | "mismatch" };

/**
 * Whether the output a saved graph carries for a pick node is the one the judgement gives. The server's planner and the CLI use this
 * and nothing else: they read the stored file only when it is exactly what `resolvePick` says, and refuse (before any spend) otherwise.
 * They never recompute another file in its place.
 */
export function savedPickOutput(upstream: PickUpstream | null, pickData: Readonly<Record<string, unknown>> | undefined): SavedPickOutput {
  const resolved = resolvePick(upstream, pickIndexOf(pickData), pickBindingOf(pickData));
  if (resolved.state !== "ready" || resolved.file === null) return { ok: false, reason: resolved.state };
  const output = pickOutputOf(resolved.file);
  return pickData?.serverNodeId === output.serverNodeId && pickData?.imageUrl === output.imageUrl
    ? { ok: true, filename: resolved.file, url: output.imageUrl }
    : { ok: false, reason: "mismatch" };
}
