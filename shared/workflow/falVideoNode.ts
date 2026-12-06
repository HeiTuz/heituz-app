import {
  FAL_VIDEO_SPECS, falVideoDefaults, isFalVideoModel,
  type FalVideoMode, type FalVideoModelId, type FalVideoResolution,
} from "../video/falVideo.js";
import type { CapabilityCheck, WorkflowIssue } from "./validate.js";

/**
 * Settings of a fal video node (`video.fal`). Each node is bound to one model (`falModel`, chosen when the node is made), so the
 * only per-node values are the ones the model's contract lets a user change (shared/video/falVideo.ts). An absent value is the
 * model's default: 5 seconds, 720p, audio on where the model has a switch, no end frame.
 */

export const FAL_NODE_DATA_TYPE = "fal-video";
export const FAL_NODE_RENDERER = "falVideoNode";
/** Image sockets of the node: `img1` is the first frame, `img2` the last frame (models that take one). */
export const FAL_VIDEO_MAX_IMAGES = 2;

export interface FalVideoNodeSettings {
  readonly model: FalVideoModelId;
  readonly duration: number;
  readonly resolution: FalVideoResolution;
  /** The text-to-video ratio. An image-to-video request leaves it out where the model keeps the picture's own ratio. */
  readonly aspectRatio: string;
  readonly audio: boolean | "always";
  readonly endFrame: boolean;
}

export type FalVideoNodeIssueReason = "model" | "duration" | "resolution" | "aspectRatio" | "audio" | "endFrame" | "startFrameCount" | "endFrameCount" | "endNeedsStart";

export interface FalVideoNodeIssue {
  readonly reason: FalVideoNodeIssueReason;
  readonly message: string;
}

export type FalVideoSettingsResult =
  | { readonly ok: true; readonly settings: FalVideoNodeSettings }
  | { readonly ok: false; readonly issue: FalVideoNodeIssue };

const present = (value: unknown): boolean => value !== undefined && value !== null;
const fail = (reason: FalVideoNodeIssueReason, message: string): FalVideoSettingsResult => ({ ok: false, issue: { reason, message } });

/** The settings a fal video node was saved with: an absent value is the model's default, a present one must be valid for the model. */
export function parseFalVideoNodeParams(params: Readonly<Record<string, unknown>>): FalVideoSettingsResult {
  const { falModel: model, falDuration: duration, falResolution: resolution, falAspectRatio: aspectRatio, falAudio: audio, falEndFrame: endFrame } = params;
  if (!isFalVideoModel(model)) return fail("model", "a fal video node needs one of its three models");
  const spec = FAL_VIDEO_SPECS[model];
  const defaults = falVideoDefaults(model, "text-to-video");
  if (present(duration) && (typeof duration !== "number" || !Number.isInteger(duration) || duration < spec.duration.min || duration > spec.duration.max)) {
    return fail("duration", `duration must be a whole number of seconds from ${spec.duration.min} to ${spec.duration.max}`);
  }
  if (present(resolution) && !(spec.resolutions as readonly unknown[]).includes(resolution)) return fail("resolution", `resolution must be one of: ${spec.resolutions.join(", ")}`);
  const ratios = spec.aspectRatios["text-to-video"] ?? [];
  if (present(aspectRatio) && !(ratios as readonly unknown[]).includes(aspectRatio)) return fail("aspectRatio", `aspectRatio must be one of: ${ratios.join(", ")}`);
  if (present(audio) && typeof audio !== "boolean") return fail("audio", "audio must be true or false");
  if (present(endFrame) && typeof endFrame !== "boolean") return fail("endFrame", "endFrame must be true or false");
  if (endFrame === true && !spec.endFrame) return fail("endFrame", `${spec.label} takes no last frame`);
  return { ok: true, settings: {
    model, duration: (duration as number | undefined) ?? defaults.duration, resolution: (resolution as FalVideoResolution | undefined) ?? defaults.resolution,
    aspectRatio: (aspectRatio as string | undefined) ?? defaults.aspectRatio ?? ratios[0] ?? "16:9",
    audio: spec.audio === "always" ? "always" : (audio as boolean | undefined) ?? true, endFrame: endFrame === true,
  } };
}

/** Text-to-video without a first frame, image-to-video with one. A last frame alone has no mode. */
export const falVideoModeOf = (startCount: number): FalVideoMode => (startCount > 0 ? "image-to-video" : "text-to-video");

/** Everything that keeps a node with these settings and these connected images from being sent; empty when it can run. */
export function falVideoNodeIssues(params: Readonly<Record<string, unknown>>, start: number, end: number): FalVideoNodeIssue[] {
  const parsed = parseFalVideoNodeParams(params);
  if (parsed.ok === false) return [parsed.issue];
  const issues: FalVideoNodeIssue[] = [];
  if (start > 1) issues.push({ reason: "startFrameCount", message: "a fal video takes one first frame" });
  if (end > 0 && !parsed.settings.endFrame) issues.push({ reason: "endFrameCount", message: "a last frame needs the last-frame option switched on" });
  if (end > 1) issues.push({ reason: "endFrameCount", message: "a fal video takes one last frame" });
  if (end > 0 && start === 0) issues.push({ reason: "endNeedsStart", message: "a last frame needs a first frame" });
  return issues;
}

/** The same rules as a workflow capability hook, for `validateWorkflow`: socket 1 of `refs` is the first frame, socket 2 the last. */
export const falVideoNodeCheck: CapabilityCheck = (node, inbound) => {
  if (node.type !== "video.fal") return [];
  const images = inbound.find((group) => group.port === "refs")?.edges.length ?? 0;
  return falVideoNodeIssues(node.params, Math.min(images, 1), Math.max(images - 1, 0))
    .map((issue): WorkflowIssue => ({ code: "CAPABILITY_LIMIT_EXCEEDED", message: issue.message, node: node.id }));
};

