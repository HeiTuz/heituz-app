import { parseVideoNodeOptions } from "../../shared/workflow/videoNode.js";
import type { TemplateGraph, TemplateGraphEdge, WorkflowNodeKind } from "./workflowGraph.js";

/**
 * The Grok Video (video.generate) parts of a saved template as `heituz workflow` reads it: the settings the node carries, the
 * image sockets its template edges name, and the node edits that can change them; the shared values and rules are in
 * shared/workflow/videoNode.ts. A video node is never a run target.
 */

export const VIDEO_EDIT_FIELDS = ["duration", "resolution", "aspectRatio", "imageRole"] as const;
export type VideoEditField = (typeof VIDEO_EDIT_FIELDS)[number];
export const VIDEO_EDIT_KEYS = [["duration", "videoDuration"], ["resolution", "videoResolution"], ["aspectRatio", "videoAspectRatio"], ["imageRole", "videoImageRole"]] as const;

export interface VideoNodeSettings { duration: number | null; resolution: string | null; aspectRatio: string | null; imageRole: string | null }

export function videoParamsOf(data: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(data.videoResolution === undefined ? {} : { videoResolution: data.videoResolution }),
    ...(data.videoAspectRatio === undefined ? {} : { videoAspectRatio: data.videoAspectRatio }),
    ...(data.videoDuration === undefined ? {} : { videoDuration: data.videoDuration }),
    ...(data.videoImageRole === undefined ? {} : { videoImageRole: data.videoImageRole }),
  };
}

/** The settings a video node carries, with the defaults the node uses for what it does not say (null when a saved value is not valid). */
export function videoSettingsOf(data: Record<string, unknown>): VideoNodeSettings {
  const parsed = parseVideoNodeOptions(videoParamsOf(data));
  if (parsed.ok === false) return { duration: null, resolution: null, aspectRatio: null, imageRole: null };
  const { duration, resolution, aspectRatio, imageRole } = parsed.options;
  return { duration, resolution, aspectRatio, imageRole };
}

export function videoEditValues(rawSet: Record<string, unknown>): { ok: true; values: Record<string, unknown> } | { ok: false; message: string } {
  const values: Record<string, unknown> = {};
  for (const [field, key] of VIDEO_EDIT_KEYS) {
    if (!(field in rawSet)) continue;
    const checked = parseVideoNodeOptions({ [key]: rawSet[field] });
    if (checked.ok === false) return { ok: false, message: checked.issue.message };
    values[field] = rawSet[field];
  }
  return { ok: true, values };
}

const IMG_SLOT = /^img([1-9][0-9]*)$/;
const isPromptKind = (kind: WorkflowNodeKind | undefined): boolean => kind === "text" || kind === "mpw";

/**
 * Slots (img1, img2, ...) for the image edges into each video node, the way the studio draws them: a template edge that names a
 * slot keeps it, the others take the lowest free one in edge order; prompt edges are not image inputs.
 */
export function videoInputSlots(graph: TemplateGraph, kinds: ReadonlyMap<string, WorkflowNodeKind>): Map<string, number> {
  const slots = new Map<string, number>();
  const used = new Map<string, Set<number>>();
  const takenBy = (target: string): Set<number> => { const set = used.get(target) ?? new Set<number>(); used.set(target, set); return set; };
  const incoming = graph.edges.filter((edge) => (kinds.get(edge.target) === "video" || kinds.get(edge.target) === "falVideo") && !isPromptKind(kinds.get(edge.source)) && edge.targetHandle !== "prompt-in");
  for (const edge of incoming) {
    const match = IMG_SLOT.exec(edge.targetHandle ?? "");
    if (match) { slots.set(edge.id, Number(match[1])); takenBy(edge.target).add(Number(match[1])); }
  }
  for (const edge of incoming) {
    if (slots.has(edge.id)) continue;
    const taken = takenBy(edge.target);
    let slot = 1;
    while (taken.has(slot)) slot += 1;
    taken.add(slot);
    slots.set(edge.id, slot);
  }
  return slots;
}

/** A clip is a result, never part of a template, and the node draws at least as many image sockets as its own edges reach. */
export function videoSessionData(data: Record<string, unknown>, edges: readonly TemplateGraphEdge[], nodeId: string, slots: ReadonlyMap<string, number>): void {
  delete data.video;
  const highest = Math.max(0, ...edges.filter((edge) => edge.target === nodeId).map((edge) => slots.get(edge.id) ?? 0));
  if (highest > 1) data.inputCount = Math.max(highest, typeof data.inputCount === "number" ? data.inputCount : 1);
}

export function videoListing(nodes: readonly { id: string; data?: Record<string, unknown> }[]) {
  return { videoNodes: nodes.length, videos: nodes.map((node) => ({ nodeId: node.id, ...videoSettingsOf(node.data ?? {}) })) };
}

export function videoCurrent(data: Record<string, unknown>, promptFed: boolean, inputs: readonly { handle: string; from: string; fromKind: string }[]): Record<string, unknown> {
  return {
    prompt: typeof data.prompt === "string" ? data.prompt : "",
    promptFromNode: promptFed,
    ...videoSettingsOf(data),
    inputCount: typeof data.inputCount === "number" && Number.isInteger(data.inputCount) && data.inputCount > 0 ? data.inputCount : 1,
    inputs,
    runsInApp: true,
  };
}

