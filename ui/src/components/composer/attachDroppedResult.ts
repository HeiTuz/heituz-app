import { addResultReference } from "../../lib/resultReference";
import type { VideoReferenceDragPayload } from "../../lib/videoContinuity";
import { useAppStore } from "../../store/useAppStore";

/**
 * A result dragged into the composer takes the same road as "add as reference": the tray's room is checked, the draft is
 * guarded while the image loads, and the new chip says which result it came from. The tags it adds are then put in the prompt
 * at the caret (`insertTags` is the composer's own).
 */
export async function attachDroppedResult(
  item: VideoReferenceDragPayload,
  caret: number,
  insertTags: (knownTokenIds: ReadonlySet<string>, caret: number) => number,
): Promise<void> {
  const src = item.url || item.image;
  if (!src) return;
  const known = new Set(useAppStore.getState().trayItems.map((entry) => entry.tokenId));
  const outcome = await addResultReference({ image: src, ...(item.url ? { url: item.url } : {}), ...(item.filename ? { filename: item.filename } : {}) });
  if (outcome === "added") insertTags(known, caret);
}
