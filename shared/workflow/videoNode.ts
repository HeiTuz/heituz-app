import type { CapabilityCheck, WorkflowIssue } from "./validate.js";

/**
 * Settings of the Grok Video 1.5 node (`video.generate`). The node is bound to one model, so there is no model option; the
 * limits below are the ones the video route enforces for that model (lib/imageModels.ts: VALID_VIDEO_RESOLUTIONS,
 * VALID_VIDEO_ASPECT_RATIOS, MIN/MAX_VIDEO_DURATION, MAX_REF2V_REFERENCES, validateVideoResolutionForRequest). `shared/` cannot reach into
 * `lib/`, so tests/grok-video-node-shared.test.ts pins every value here to the route's own.
 */
export const VIDEO_NODE_MODEL = "grok-imagine-video-1.5";
export const VIDEO_RESOLUTIONS = ["480p", "720p", "1080p"] as const;
export const VIDEO_ASPECT_RATIOS = ["auto", "16:9", "4:3", "3:2", "1:1", "2:3", "3:4", "9:16"] as const;
export const VIDEO_DURATION_MIN = 1;
export const VIDEO_DURATION_MAX = 15;
export const VIDEO_DURATION_DEFAULT = 6;
/** Reference images of reference-to-video. */
export const VIDEO_MAX_REFERENCE_IMAGES = 14;
export const VIDEO_IMAGE_ROLES = ["start", "reference"] as const;

export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];
export type VideoAspectRatio = (typeof VIDEO_ASPECT_RATIOS)[number];
export type VideoImageRole = (typeof VIDEO_IMAGE_ROLES)[number];
export type VideoMode = "text-to-video" | "image-to-video" | "reference-to-video";

export interface VideoNodeOptions {
  readonly resolution: VideoResolution;
  readonly aspectRatio: VideoAspectRatio;
  readonly duration: number;
  readonly imageRole: VideoImageRole;
}

export const VIDEO_NODE_DEFAULTS: VideoNodeOptions = {
  resolution: "720p", aspectRatio: "auto", duration: VIDEO_DURATION_DEFAULT, imageRole: "start",
};

export type VideoIssueReason = "resolution" | "aspectRatio" | "duration" | "imageRole" | "startFrameCount" | "referenceCount" | "referenceResolution";

export interface VideoNodeIssue {
  readonly reason: VideoIssueReason;
  readonly message: string;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

export type VideoOptionsResult =
  | { readonly ok: true; readonly options: VideoNodeOptions }
  | { readonly ok: false; readonly issue: VideoNodeIssue };

/** The options a video node was saved with: an absent value is the default, a present one must be valid. */
export function parseVideoNodeOptions(params: Readonly<Record<string, unknown>>): VideoOptionsResult {
  const { videoResolution: resolution = VIDEO_NODE_DEFAULTS.resolution, videoAspectRatio: aspectRatio = VIDEO_NODE_DEFAULTS.aspectRatio,
    videoDuration: duration = VIDEO_NODE_DEFAULTS.duration, videoImageRole: imageRole = VIDEO_NODE_DEFAULTS.imageRole } = params;
  const fail = (reason: VideoIssueReason, message: string): VideoOptionsResult => ({ ok: false, issue: { reason, message } });
  if (!oneOf(VIDEO_RESOLUTIONS, resolution)) return fail("resolution", `resolution must be one of: ${VIDEO_RESOLUTIONS.join(", ")}`);
  if (!oneOf(VIDEO_ASPECT_RATIOS, aspectRatio)) return fail("aspectRatio", `aspectRatio must be one of: ${VIDEO_ASPECT_RATIOS.join(", ")}`);
  if (typeof duration !== "number" || !Number.isInteger(duration) || duration < VIDEO_DURATION_MIN || duration > VIDEO_DURATION_MAX) {
    return fail("duration", `duration must be an integer between ${VIDEO_DURATION_MIN} and ${VIDEO_DURATION_MAX} seconds`);
  }
  if (!oneOf(VIDEO_IMAGE_ROLES, imageRole)) return fail("imageRole", `imageRole must be one of: ${VIDEO_IMAGE_ROLES.join(", ")}`);
  return { ok: true, options: { resolution, aspectRatio, duration, imageRole } };
}

/** One image is the first frame or a reference as the node says; two or more are always references. */
export function videoModeOf(imageRole: VideoImageRole, imageCount: number): VideoMode {
  if (imageCount <= 0) return "text-to-video";
  return imageCount === 1 && imageRole === "start" ? "image-to-video" : "reference-to-video";
}

/** The most images the node takes: a first frame is one picture, references go up to the model's limit. */
export function videoMaxImages(imageRole: VideoImageRole): number {
  return imageRole === "start" ? 1 : VIDEO_MAX_REFERENCE_IMAGES;
}

/** Everything that keeps a node with these settings and `imageCount` connected images from being sent; empty when it can run. */
export function videoNodeIssues(params: Readonly<Record<string, unknown>>, imageCount: number): VideoNodeIssue[] {
  const parsed = parseVideoNodeOptions(params);
  if (parsed.ok === false) return [parsed.issue];
  const { options } = parsed;
  const issues: VideoNodeIssue[] = [];
  if (imageCount > videoMaxImages(options.imageRole)) {
    issues.push(options.imageRole === "start"
      ? { reason: "startFrameCount", message: "a first-frame video takes one image; use reference images for more" }
      : { reason: "referenceCount", message: `a video takes at most ${VIDEO_MAX_REFERENCE_IMAGES} reference images, got ${imageCount}` });
  }
  // The route refuses 1080p for reference-to-video (a first frame or plain text is fine).
  if (options.resolution === "1080p" && videoModeOf(options.imageRole, imageCount) === "reference-to-video") {
    issues.push({ reason: "referenceResolution", message: "1080p video needs no images or a single first frame; reference images are limited to 720p" });
  }
  return issues;
}

/** The same rules as a workflow capability hook, for `validateWorkflow`. */
export const videoNodeCheck: CapabilityCheck = (node, inbound) => {
  if (node.type !== "video.generate") return [];
  const images = inbound.find((group) => group.port === "refs")?.edges.length ?? 0;
  return videoNodeIssues(node.params, images).map((issue): WorkflowIssue => ({ code: "CAPABILITY_LIMIT_EXCEEDED", message: issue.message, node: node.id }));
};
