import { isFalVideoNode } from "./falVideoNodeKind";

/** A video node (the Grok Video node or a fal video node): it has its own request path and is never a step of the image run engine. */
export const isVideoNode = (node: { type?: string; data?: Record<string, unknown> } | undefined): boolean =>
  node?.type === "videoNode" || node?.data?.nodeType === "video-generate" || isFalVideoNode(node);
