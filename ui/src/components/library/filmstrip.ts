/** The arithmetic of the thumbnail strip, kept apart from the component so it can be tested without a browser. */

export type StripMove = "prev" | "next" | "first" | "last";

export interface StripRange {
  /** First index to draw. */
  readonly start: number;
  /** One past the last index to draw. */
  readonly end: number;
}

/** The slice of a long strip worth drawing: what is in view plus `overscan` items on each side. */
export function stripRange(scrollLeft: number, viewport: number, count: number, pitch: number, overscan: number): StripRange {
  if (count <= 0 || pitch <= 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, scrollLeft) / pitch);
  const last = Math.ceil((Math.max(0, scrollLeft) + Math.max(0, viewport)) / pitch);
  return { start: Math.max(0, first - overscan), end: Math.min(count, last + overscan) };
}

/** Where to scroll so item `index` is fully in view, moving as little as possible; the current position when it already is. */
export function scrollToReveal(scrollLeft: number, viewport: number, index: number, pitch: number, gap: number): number {
  const left = index * pitch;
  const right = left + pitch - gap;
  if (left < scrollLeft) return left;
  if (right > scrollLeft + viewport) return Math.max(0, right - viewport);
  return scrollLeft;
}

/**
 * Which index a list shows. The chosen key wins; when it is gone from the list (a filter hid it, it was deleted) the item that
 * now sits at its old place does, and an empty list shows nothing (-1). Nothing chosen yet shows the first (the newest) item.
 */
export function resolveSelection(keys: readonly string[], key: string | null, lastIndex: number): number {
  if (keys.length === 0) return -1;
  if (key === null) return 0;
  const found = keys.indexOf(key);
  if (found >= 0) return found;
  return Math.min(Math.max(lastIndex, 0), keys.length - 1);
}

/** The index a move lands on; it stops at both ends instead of wrapping, like paging through photos. */
export function stepIndex(index: number, count: number, move: StripMove): number {
  if (count <= 0) return -1;
  if (move === "first") return 0;
  if (move === "last") return count - 1;
  return Math.min(count - 1, Math.max(0, index + (move === "next" ? 1 : -1)));
}

/** The move a key asks for: ArrowLeft/Right step through the list, Home/End jump to its ends; any other key asks for none. */
export function moveOfKey(key: string): StripMove | null {
  if (key === "ArrowLeft") return "prev";
  if (key === "ArrowRight") return "next";
  if (key === "Home") return "first";
  if (key === "End") return "last";
  return null;
}
