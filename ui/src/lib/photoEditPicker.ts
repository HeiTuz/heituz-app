import type { AppState } from "../store/storeTypes";
import type { GenerateItem } from "../types";
import { isGalleryVisibleItem } from "./galleryNavigation";
import { isVideoItem } from "./videoMedia";
import { selectCreateVisibleImage } from "../store/createVisibleImage";

/** A still image saved under a filename; the edit is baked against that file, so a result without one cannot be opened. */
function isEditablePhoto(item: GenerateItem): boolean {
  return Boolean(item.filename) && !isVideoItem(item);
}

export function photoEditRecentItems(history: readonly GenerateItem[]): GenerateItem[] {
  return history.filter((item) => isGalleryVisibleItem(item) && isEditablePhoto(item));
}

/**
 * The photo the "continue with this photo" card offers, or null when the card is not shown. It follows the create screen's
 * rule: only a result the user picked or made in this session, never the one the app restored at launch.
 */
export function photoEditCurrentCandidate(state: Pick<AppState, "currentImage" | "createResultFilename">): GenerateItem | null {
  const visible = selectCreateVisibleImage(state);
  return visible && isEditablePhoto(visible) ? visible : null;
}
