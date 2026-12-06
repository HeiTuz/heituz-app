import { t } from "../i18n";
import { layersNodeFailureText } from "./layersNodeMessages";

/** A reason a segment node stopped that the app found itself: the source problems it shares with the layers node, and its own. Stored in `split.code` beside the server's codes. */
export const SEGMENT_NODE_LOCAL_CODES = ["NODE_SOURCE_NONE", "NODE_SOURCE_EMPTY", "NODE_SOURCE_UNSUPPORTED", "NODE_SEGMENT_LOST", "NODE_PROMOTE_FAILED"] as const;
export type SegmentNodeLocalCode = (typeof SEGMENT_NODE_LOCAL_CODES)[number];

/**
 * The sentence for what a segment node says went wrong. The wording of the source problems is the layers node's (one image wired in, stored in the library);
 * the cloud's own codes read as the segments panel words them, so the node and the panel say the same thing. A code with no sentence reads as the general failure.
 */
export function segmentNodeFailureText(code: string | null | undefined): string {
  switch (code) {
    case "NODE_SOURCE_NONE": case "NODE_SOURCE_EMPTY": case "NODE_SOURCE_UNSUPPORTED": return layersNodeFailureText(code);
    case "NODE_SEGMENT_LOST": return t("segmentNode.fail.lost");
    case "NODE_PROMOTE_FAILED": return t("segmentNode.fail.promote");
    case "CLOUD_SEGMENT_RATE_LIMITED": return t("segments.rateLimited");
    case "CLOUD_SEGMENT_DISABLED": return t("segments.unavailable");
    default: return t("segments.failed");
  }
}
