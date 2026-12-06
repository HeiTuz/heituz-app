import {
  isSplitNodeType, splitNodeTypeOfCanvasNode, LAYERS_DEFAULT_MAX_IMAGES, LAYERS_DEFAULT_SIZE, LAYERS_DEFAULT_TEXT_RECOGNITION,
  LAYERS_MAX_IMAGES_MAX, LAYERS_MAX_IMAGES_MIN, LAYERS_SIZES, type SplitNodeType,
} from "../../shared/workflow/splitNodes.js";
import { isPickNodeType } from "../../shared/workflow/pickNode.js";
import type { Workflow } from "../../shared/workflow/schema.js";
import type { StoredFile } from "./runOutcome.js";
import type { SessionGraph } from "./workflowGraph.js";
import { pickOutputFile } from "./workflowPickNode.js";

/**
 * The split nodes (image.layers, image.segment) as `heituz graph` and `heituz workflow` read them. They are app-only: the image
 * run never plans them and the CLI never sends their request (it is confirmed and made from the app, where its price is shown).
 * What the CLI can do is read what the app left in the saved session: the node's current output (the picked library file, as
 * `serverNodeId` + `imageUrl`) and the list of every file of the result (`split.items`). A node with no output cannot feed
 * anything, and that is said before any paid step starts (DERIVED_NODE_NOT_RUN), not after it.
 *
 * The pick node (workflowPickNode.ts) is read by the same rule as a split node: it is app-only, and a reader of one that has no
 * usable output is refused before any paid step. The readers are named here with the split nodes' (`unrunSplitReaders`).
 */

export const DERIVED_NODE_NOT_RUN = "DERIVED_NODE_NOT_RUN";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** The URL of a library file: each path part encoded, the way the server writes it. */
const generatedUrlOf = (filename: string): string => `/generated/${filename.split("/").map(encodeURIComponent).join("/")}`;
/** A flat library file name: one path part, no escape (the same rule as ui/src/lib/splitNode.ts `isFlatLibraryFile`). */
const isFlatLibraryFile = (filename: string): boolean => filename !== "" && !/[\\/\0?#]/.test(filename) && filename !== "." && filename !== "..";
/** A cut-out of the segmenter as the library lists it (the same rule as ui/src/lib/splitNode.ts `SEGMENT_CUT`). */
const SEGMENT_CUT = /^segments\/([0-9a-f]{64})\/(\d+\.png)$/;
const ROLES: ReadonlySet<string> = new Set(["base", "layer", "segment"]);
/** The image files a node hands on: what the video route and the engine read (the same set as workflowVideo's reading of a generated file). */
const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;
/** A library file's stem, the way the app sets `serverNodeId` (ui/src/lib/splitNode.ts `stemOf`). */
const stemOf = (filename: string): string => filename.replace(/\.[^.]+$/, "");

/** The split type of a workflow node type, or null. */
export const splitTypeOf = (type: string | undefined): SplitNodeType | null => isSplitNodeType(type) ? type : null;

function dataOf(graph: SessionGraph, id: string): Record<string, unknown> {
  return graph.nodes.find((node) => node.id === id)?.data ?? {};
}

/**
 * The file a split node hands downstream now (its `image` output): the library file named by `imageUrl`, with `serverNodeId` set
 * beside it. Both are set together or both are null, so a node holding one of them has no output. The two must name the same file
 * (the id is the file's stem), because the server reads a node's refs by the id and its source by the URL, and an image file only:
 * the video reading and the run both go by this one rule, so a value the app would never write is refused before a paid step.
 */
export function splitOutputFile(data: Record<string, unknown>): StoredFile | null {
  const { serverNodeId, imageUrl } = data;
  if (typeof serverNodeId !== "string" || serverNodeId === "" || typeof imageUrl !== "string" || !imageUrl.startsWith("/generated/")) return null;
  let filename: string;
  try { filename = decodeURIComponent(imageUrl.slice("/generated/".length)); } catch { return null; }
  return isFlatLibraryFile(filename) && IMAGE_FILE.test(filename) && stemOf(filename) === serverNodeId
    ? { filename, path: null, url: generatedUrlOf(filename) } : null;
}

/**
 * Every file of a split node's result (its `images` output), in the order the app listed them. A saved graph is data from disk, so an
 * item that does not have the shape is dropped: a layer needs a flat file name, a cut-out the library's own folder. A cut-out is
 * saved under a flat name made of its folder (`seg_<hash>_<n>.png`), as the app's zip does, and fetched from its real address.
 */
export function splitItemFiles(data: Record<string, unknown>): StoredFile[] {
  const items = record(data.split).items;
  const files = new Map<string, StoredFile>();
  for (const value of Array.isArray(items) ? items : []) {
    const item = record(value);
    const { filename, role } = item;
    if (typeof filename !== "string" || typeof role !== "string" || !ROLES.has(role)) continue;
    const cut = SEGMENT_CUT.exec(filename);
    if (role === "segment" ? cut === null : !isFlatLibraryFile(filename)) continue;
    const file: StoredFile = cut ? { filename: `seg_${cut[1]}_${cut[2]}`, path: null, url: generatedUrlOf(filename) }
      : { filename, path: null, url: generatedUrlOf(filename) };
    if (!files.has(file.url)) files.set(file.url, file);
  }
  return [...files.values()];
}

/** The split nodes of a saved session as a listing names them: what each is and what is set, never its prompt text or its files. */
export function splitListing(graph: { readonly nodes: readonly { readonly id: string; readonly type?: string | undefined; readonly data?: Record<string, unknown> | undefined }[] }) {
  const nodes = graph.nodes.flatMap((node) => {
    const type = splitNodeTypeOfCanvasNode(node);
    return type ? [{ id: node.id, type, data: node.data ?? {} }] : [];
  });
  const one = (node: (typeof nodes)[number]) => node.type === "image.layers" ? {
    nodeId: node.id, type: node.type,
    layersSize: (LAYERS_SIZES as readonly unknown[]).includes(node.data.layersSize) ? node.data.layersSize : LAYERS_DEFAULT_SIZE,
    maxImages: typeof node.data.maxImages === "number" && Number.isInteger(node.data.maxImages) && node.data.maxImages >= LAYERS_MAX_IMAGES_MIN && node.data.maxImages <= LAYERS_MAX_IMAGES_MAX
      ? node.data.maxImages : LAYERS_DEFAULT_MAX_IMAGES,
    textRecognition: typeof node.data.textRecognition === "boolean" ? node.data.textRecognition : LAYERS_DEFAULT_TEXT_RECOGNITION,
    layersPrompt: typeof node.data.layersPrompt === "string" && node.data.layersPrompt !== "", runsInApp: true,
  } : { nodeId: node.id, type: node.type, runsInApp: true };
  return { splitNodes: nodes.length, splits: nodes.map(one) };
}

export interface UnrunSplitReader {
  /** The split node that shows nothing to read. */
  readonly node: string;
  readonly reader: string;
  readonly readerType: string;
  readonly port: string;
  /** Why a pick node has no output (a PickState or "mismatch"); set for a pick node only, so a split node's entry is what it always was. */
  readonly reason?: string;
}

/**
 * The nodes of a run that read a split node, or a pick node, showing nothing: an image node (its `source` or `refs`), a prompt writer that feeds one
 * (its `refs`), a video node, and, when the run saves files, a save node. Only the readers the run would use are named: a writer that
 * is off, or that feeds no image node, shows nothing and reads nothing.
 */
export function unrunSplitReaders(workflow: Workflow, graph: SessionGraph, options: { readonly saves: boolean }): UnrunSplitReader[] {
  const types = new Map(workflow.nodes.map((node) => [node.id, node.type] as const));
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node] as const));
  const feedsImage = (writer: string): boolean => {
    const seen = new Set<string>([writer]);
    const queue = [writer];
    while (queue.length) {
      const current = queue.pop()!;
      for (const edge of workflow.edges) {
        if (edge.from.node !== current || edge.to.port !== "prompt" || seen.has(edge.to.node)) continue;
        const type = types.get(edge.to.node);
        if (type === "image.generate") return true;
        if (type === "mpw.enhance") { seen.add(edge.to.node); queue.push(edge.to.node); }
      }
    }
    return false;
  };
  // The same rule as lib/engine/request/promptChain.ts `mpwEnabledOf`: a writer that is off passes its text on and is shown nothing.
  const writerReads = (id: string) => {
    const params = nodes.get(id)?.params ?? {};
    return (Boolean(params.authModelNode) || params.mpwEnabled !== false) && feedsImage(id);
  };
  const unrun: UnrunSplitReader[] = [];
  for (const edge of workflow.edges) {
    const fromType = types.get(edge.from.node);
    const split = splitTypeOf(fromType) !== null;
    const pick = isPickNodeType(fromType);
    if (!split && !pick) continue;
    const readerType = types.get(edge.to.node);
    if (readerType === undefined) continue;
    const data = dataOf(graph, edge.from.node);
    // The one file the source hands on now: a split node's, or a pick node's (only when its saved output is the judged one).
    const picked = pick ? pickOutputFile(workflow, graph, edge.from.node) : null;
    const hasOutput = picked ? picked.ok : splitOutputFile(data) !== null;
    const missing = readerType === "image.generate" ? (edge.to.port === "source" || edge.to.port === "refs") && !hasOutput
      : readerType === "mpw.enhance" ? edge.to.port === "refs" && !hasOutput && writerReads(edge.to.node)
      : readerType === "video.generate" ? !hasOutput
      : readerType === "image.save" ? options.saves && (split && edge.from.port === "images" ? splitItemFiles(data).length === 0 : !hasOutput)
      : false;
    if (missing) unrun.push({ node: edge.from.node, reader: edge.to.node, readerType, port: edge.to.port, ...(picked && picked.ok === false ? { reason: picked.reason } : {}) });
  }
  return unrun;
}

/**
 * The refusal of a run that reads a split node, or a pick node, showing nothing, before any request is made. A run that reads split
 * nodes only gets the message and the extra it always got; one that reads a pick node says so, and each pick entry names its reason.
 */
export function splitNotRunRefusal(unrun: readonly UnrunSplitReader[]) {
  const splits = unrun.filter((entry) => entry.reason === undefined);
  const picks = unrun.filter((entry) => entry.reason !== undefined);
  const named = (entries: readonly UnrunSplitReader[]) => [...new Set(entries.map((entry) => entry.node))].join(", ");
  const parts = [
    ...(splits.length > 0 ? [`split node ${named(splits)} has no result yet, and ${splits[0]!.reader} reads it; split nodes run only in the app: run it there, then run this graph with --session.`] : []),
    ...(picks.length > 0 ? [`pick node ${named(picks)} has no image to hand on (${[...new Set(picks.map((entry) => entry.reason))].join(", ")}), and ${picks[0]!.reader} reads it; a pick node is set in the app: run its split node and choose a result there, then run this graph with --session.`] : []),
  ];
  return {
    code: DERIVED_NODE_NOT_RUN,
    message: `${parts.join(" ")} Nothing was executed`,
    extra: { nodes: unrun.map((entry) => ({ ...entry })) },
  };
}
