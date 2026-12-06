import { parseFalVideoNodeParams } from "../../shared/workflow/falVideoNode.js";

/**
 * The fal video (video.fal) parts of a saved template as heituz workflow reads it. A fal video node keeps its model and settings
 * with the session, is listed, and is never a run target; the CLI does not edit it (its quote and confirmation are the app's).
 */

export interface FalVideoNodeFacts {
  model: string | null; duration: number | null; resolution: string | null; aspectRatio: string | null; audio: boolean | "always" | null; endFrame: boolean | null;
}

const PARAM_KEYS = ["falModel", "falDuration", "falResolution", "falAspectRatio", "falAudio", "falEndFrame"] as const;

/** The settings a fal video node carries, with its model's defaults for what it does not say (nulls when a saved value is not valid for the model). */
export function falVideoFacts(data: Record<string, unknown>): FalVideoNodeFacts {
  const params = Object.fromEntries(PARAM_KEYS.filter((key) => data[key] !== undefined).map((key) => [key, data[key]]));
  const parsed = parseFalVideoNodeParams(params);
  if (parsed.ok === false) return { model: typeof data.falModel === "string" ? data.falModel : null, duration: null, resolution: null, aspectRatio: null, audio: null, endFrame: null };
  const { model, duration, resolution, aspectRatio, audio, endFrame } = parsed.settings;
  return { model, duration, resolution, aspectRatio, audio, endFrame };
}

export function falVideoListing(nodes: readonly { id: string; data?: Record<string, unknown> }[]) {
  return { falVideoNodes: nodes.length, falVideos: nodes.map((node) => ({ nodeId: node.id, ...falVideoFacts(node.data ?? {}) })) };
}

export function falVideoCurrent(data: Record<string, unknown>, promptFed: boolean): Record<string, unknown> {
  return { prompt: typeof data.prompt === "string" ? data.prompt : "", promptFromNode: promptFed, ...falVideoFacts(data), runsInApp: true };
}

