import { promptNodeKind } from "./workflowPrompt";
import { normalizeTemplateThumbnail } from "../../../shared/workflow/templateThumbnail";
import type { GraphNode } from "../store/storeTypes";

/**
 * Picks the cover image a saved template carries. Known limit: a node carries no "this is the result visual" flag, so the
 * choice is positional — the array is scanned back to front (later-added nodes win), not by any semantic marker.
 * `partialImageUrl` is deliberately ignored: a partial upload is not a cover.
 */
export function pickTemplateThumbnail(nodes: readonly GraphNode[]): string | undefined {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (promptNodeKind(node)) continue;
    const data = node.data;
    if (data.nodeType === "element-reference" || data.nodeType === "image-save" || data.nodeType === "video-generate") continue;
    if (data.video) continue;
    // The batch's first image leads; the node's own image stands in when that one is not a servable /generated/ file.
    const normalized = normalizeTemplateThumbnail(data.batchImages?.[0]?.url) ?? normalizeTemplateThumbnail(data.imageUrl);
    if (normalized) return normalized;
  }
  return undefined;
}
