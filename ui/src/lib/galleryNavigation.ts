import type { GenerateItem } from "../types";

export function getGalleryItemKey(item: Pick<GenerateItem, "filename" | "image">): string {
  return item.filename || item.image;
}

export function isGalleryVisibleItem(item: Pick<GenerateItem, "canvasVersion">): boolean {
  return !item.canvasVersion;
}

export function uniqueGalleryItems(items: GenerateItem[]): GenerateItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = getGalleryItemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A version the canvas or the editor saved of another result (the gallery lists the originals, not these). */
export function isEditedVersion(item: Pick<GenerateItem, "canvasVersion">): boolean {
  return Boolean(item.canvasVersion);
}

/** How many edited versions each original has, by the original's file name. An original without any is not in the map. */
export function editedVersionCounts(items: ReadonlyArray<Pick<GenerateItem, "canvasVersion" | "canvasSourceFilename" | "filename">>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!isEditedVersion(item) || !item.canvasSourceFilename) continue;
    counts.set(item.canvasSourceFilename, (counts.get(item.canvasSourceFilename) ?? 0) + 1);
  }
  return counts;
}
