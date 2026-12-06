import {
  alignTemplateNodeIds, applyNodeEdits, attachReference, editableNodes, emptyReferenceNodes, parseNodeEdits, referenceFeedsTarget, resolveNodeEdits,
  type NodeEdit, type ResolvedEdit, type SessionGraph, type TemplateGraph,
} from "./workflowGraph.js";
import { AttachError, attachReferenceFiles, attachSlotFiles, discardAttached, isNothing, thingsOf, type AttachedThings } from "./workflowAttach.js";
import { settleSlotPhotos, pendingSlotPhoto, stylingEditProblem } from "./workflowStylingEdit.js";
import { readReferenceFiles, type ReferenceFile } from "./workflowReferenceFiles.js";
import type { AttachedReferenceRecord } from "./workflowReferenceDelivery.js";

/**
 * The steps of `workflow plan --edits` that come before the app is asked for anything (checks on the edits, the photo files and
 * the graph) and the one that writes (putting the photos into the app). They return a refusal instead of exiting, so the command
 * decides how to report it and tests can read it. Nothing here creates a session.
 */

export interface EditRefusal { readonly code: string; readonly message: string; readonly extra?: Record<string, unknown> | undefined }

/** `--edits` is a JSON array of `{ node, set }`: parsed and checked with no file and no network. */
export function parseEditsFlag(raw: string | undefined): { ok: true; edits: NodeEdit[] } | EditRefusal & { ok: false } {
  if (raw === undefined) return { ok: true, edits: [] };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { ok: false, code: "WORKFLOW_EDIT_INVALID", message: "--edits is not valid JSON" }; }
  const parsed = parseNodeEdits(value);
  if (parsed.ok === true) return parsed;
  return { ok: false, code: parsed.code, message: parsed.message, ...(parsed.candidates ? { extra: { candidates: parsed.candidates } } : {}) };
}

/** The new photos a styling edit puts in its slots (a null slot only empties it), in slot order as the caller wrote them. */
const slotPhotosOf = (edit: { readonly set: NodeEdit["set"] }): string[] => Object.values(edit.set.slots ?? {}).flatMap((photos) => photos ?? []);

/** Reads and checks every photo the edits name, before the app is contacted. */
export async function loadEditPhotos(edits: readonly NodeEdit[], maxB64Bytes: number): Promise<{ ok: true; photos: Map<string, ReferenceFile> } | EditRefusal & { ok: false }> {
  const paths = [...new Set(edits.flatMap((edit) => [...(edit.set.images ?? []), ...slotPhotosOf(edit)]))];
  if (paths.length === 0) return { ok: true, photos: new Map() };
  const read = await readReferenceFiles(paths, maxB64Bytes);
  if (read.ok === true) return { ok: true, photos: read.files };
  return { ok: false, code: read.code, message: read.message, extra: { path: read.path } };
}

export interface GraphEditInput {
  /** The template instantiated by the app, as it came. */
  readonly source: TemplateGraph;
  /** The same template as the app exports it (its own node ids). */
  readonly exported: TemplateGraph;
  /** The graph about to be saved (`sessionGraphOfTemplate` of `source`, the top-level prompt already applied). */
  readonly graph: SessionGraph;
  /** The image nodes the run targets. */
  readonly targets: readonly string[];
  readonly edits: readonly NodeEdit[];
  /** The node the top-level `--prompt` went to, if it was given: an edit may not set that node's prompt again. */
  readonly promptNodeId: string | null;
}

/**
 * Resolves the edits against the template's nodes, applies the ones that change node data, and checks that every image-load
 * node the plan reads ends up with a photo: a node named by an edit with `images`, or one that already holds one. A photo for a node the
 * target does not read, or an image-load node left empty, is refused here, before any photo is imported.
 */
export function planGraphEdits(input: GraphEditInput): { ok: true; graph: SessionGraph; resolved: ResolvedEdit[] } | EditRefusal & { ok: false } {
  const aligned = alignTemplateNodeIds(input.exported, input.source);
  if (aligned.ok === false) return { ok: false, code: aligned.code, message: aligned.message };
  const resolution = resolveNodeEdits(editableNodes(input.source, aligned.byTemplateId), input.edits);
  if (resolution.ok === false) return { ok: false, code: resolution.code, message: resolution.message, ...(resolution.candidates ? { extra: { candidates: resolution.candidates } } : {}) };
  const { resolved } = resolution;
  const promptTwice = resolved.find((edit) => edit.nodeId === input.promptNodeId && edit.set.prompt !== undefined);
  if (promptTwice) {
    return { ok: false, code: "WORKFLOW_EDIT_CONFLICT", extra: { candidates: [promptTwice.node] },
      message: `--prompt already sets the prompt of node "${promptTwice.node}"; set it in only one place` };
  }
  const graph = applyNodeEdits(input.graph, resolved);
  const filled = new Set<string>();
  for (const edit of resolved) {
    if (edit.set.images === undefined) continue;
    if (!referenceFeedsTarget(graph, edit.nodeId, input.targets)) {
      return { ok: false, code: "WORKFLOW_REFERENCE_NOT_CONNECTED", extra: { node: edit.node },
        message: `node "${edit.node}" is not connected to the image node that is run (${input.targets.join(", ")}), so its photos would never be sent; connect it to one of the generator's img inputs` };
    }
    filled.add(edit.nodeId);
  }
  // A styling node is judged on the edited data, with new photos under placeholder names: what the plan would refuse it for is refused here, before any photo is imported.
  for (const edit of resolved) {
    if (edit.kind !== "styling") continue;
    if (slotPhotosOf(edit).length > 0 && !referenceFeedsTarget(graph, edit.nodeId, input.targets)) {
      return { ok: false, code: "WORKFLOW_REFERENCE_NOT_CONNECTED", extra: { node: edit.node },
        message: `node "${edit.node}" is not connected to the image node that is run (${input.targets.join(", ")}), so its photos would never be sent; connect its prompt output to the generator` };
    }
    const problem = stylingEditProblem(edit.node, graph.nodes.find((node) => node.id === edit.nodeId)!.data);
    if (problem) return { ok: false, code: problem.code, extra: { node: edit.node, problems: problem.problems }, message: problem.message };
  }
  const empty = emptyReferenceNodes(graph, input.targets, filled);
  if (empty.length > 0) {
    return { ok: false, code: "WORKFLOW_REFERENCE_EMPTY", extra: { nodes: empty },
      message: `the image-load node ${empty.join(", ")} has no photo: pass edits [{"node":"kind:reference","set":{"images":["/abs/photo.png"]}}]` };
  }
  return { ok: true, graph, resolved };
}

/** The `leftovers` entry of a refusal: what this command made in the app and could not remove again; nothing when the app is clean. */
export function leftoversExtra(things: AttachedThings): { leftovers: { files: readonly string[]; elementIds: readonly string[] } } | Record<string, never> {
  return isNothing(things) ? {} : { leftovers: { files: things.files, elementIds: things.elementIds } };
}

/**
 * Puts each edit's photos into the app and attaches them to the graph's node. The first failure stops it, and what was made so far
 * (earlier edits' elements and files, the failing edit's imported files) is removed again; `extra.leftovers` names what the app kept.
 * A styling node's photos are library files only (`slotFiles`, removed with the rest when the plan is refused): each slot then names
 * its files, and the check that the plan carries them reads the same record as an element's (`attached`, owned false, no element).
 */
export async function attachEditPhotos(base: string, graph: SessionGraph, resolved: readonly ResolvedEdit[], photos: ReadonlyMap<string, ReferenceFile>):
  Promise<{ ok: true; graph: SessionGraph; attached: AttachedReferenceRecord[]; slotFiles: string[] } | EditRefusal & { ok: false }> {
  let next = graph;
  const attached: AttachedReferenceRecord[] = [];
  const slotFiles: string[] = [];
  for (const edit of resolved) {
    if (edit.set.images === undefined && slotPhotosOf(edit).length === 0) continue;
    try {
      if (edit.set.images !== undefined) {
        const element = await attachReferenceFiles(base, edit.set.images.map((path) => photos.get(path)!));
        next = attachReference(next, edit.nodeId, element);
        attached.push({ node: edit.node, nodeId: edit.nodeId, elementId: element.elementId, elementName: element.elementName, images: element.images, owned: element.owned });
        continue;
      }
      const paths = [...new Set(slotPhotosOf(edit))];
      const images = await attachSlotFiles(base, paths.map((path) => photos.get(path)!));
      slotFiles.push(...images.map((image) => image.filename));
      const stored = new Map(images.map((image) => [pendingSlotPhoto(image.path), image.filename] as const));
      next = { ...next, nodes: next.nodes.map((node) => node.id === edit.nodeId ? { ...node, data: settleSlotPhotos(node.data, stored) } : node) };
      attached.push({ node: edit.node, nodeId: edit.nodeId, elementId: "", elementName: "styling slots", images, owned: false });
    } catch (error) {
      if (!(error instanceof AttachError)) throw error;
      const earlier = thingsOf(attached);
      const left = await discardAttached(base, { files: [...earlier.files, ...slotFiles], elementIds: earlier.elementIds });
      const leftovers: AttachedThings = { files: [...error.leftovers.files, ...left.files], elementIds: [...error.leftovers.elementIds, ...left.elementIds] };
      return { ok: false, code: error.code, message: error.message,
        extra: { node: edit.node, stage: error.stage, path: error.path, serverCode: error.serverCode, ...leftoversExtra(leftovers) } };
    }
  }
  return { ok: true, graph: next, attached, slotFiles };
}
