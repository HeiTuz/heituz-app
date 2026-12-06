import { FAL_NODE_DATA_TYPE, FAL_NODE_RENDERER } from "../../../shared/workflow/falVideoNode";

/** The fal video nodes (Grok Video 1.5, Seedance 2.5, Wan 3.0): fixed-model nodes with their own request path, never a step of the image run. */
export const isFalVideoNode = (node: { type?: string; data?: Record<string, unknown> } | undefined): boolean =>
  node?.type === FAL_NODE_RENDERER || node?.data?.nodeType === FAL_NODE_DATA_TYPE;

/** What the server last said about the request of a fal video node (the facts of its job view the node shows). */
export interface FalNodeJob {
  readonly state: import("../../../shared/video/falVideo").FalVideoJobState;
  readonly canceled: boolean;
  readonly charge: "none" | "possible" | "unknown" | null;
  readonly lookup: boolean;
  readonly code: string | null;
  /** The place in fal's queue while the request waits, when the server said. */
  readonly queue: number | null;
}
