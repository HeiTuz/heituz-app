/**
 * Moving between the results of a conversation: by key, by the viewer's previous/next buttons, by a swipe. All of it is
 * looking; none of it changes which picture the assistant edits.
 */

export type PagerStep = -1 | 1;

type Identified = { id: string };

/** A swipe counts once the finger has travelled this far sideways. */
export const SWIPE_MIN_DISTANCE = 48;

/** Where the result on screen stands among the conversation's results, or null when it is not one of them. */
export function positionOf(images: readonly Identified[], currentId: string | null): { index: number; count: number } | null {
  const index = currentId === null ? -1 : images.findIndex((image) => image.id === currentId);
  return index < 0 ? null : { index, count: images.length };
}

/** The result one step from the one on screen. Null at either end: the row does not wrap around. */
export function neighbourOf(images: readonly Identified[], currentId: string | null, step: PagerStep): string | null {
  const position = positionOf(images, currentId);
  if (!position) return null;
  return images[position.index + step]?.id ?? null;
}

/** The result a key moves to, or null when the key is not for moving or there is nowhere left to go. */
export function resultForKey(images: readonly Identified[], currentId: string | null, key: string): string | null {
  if (images.length === 0) return null;
  const index = positionOf(images, currentId)?.index ?? 0;
  let next = index;
  if (key === "ArrowLeft" || key === "ArrowUp") next = Math.max(0, index - 1);
  else if (key === "ArrowRight" || key === "ArrowDown") next = Math.min(images.length - 1, index + 1);
  else if (key === "Home") next = 0;
  else if (key === "End") next = images.length - 1;
  return next === index ? null : images[next]!.id;
}

/**
 * What a finger's travel means. Dragging the picture to the left brings the next one; to the right, the one before. A
 * travel that is mostly up or down is a scroll, and a short one is a press.
 */
export function swipeStep(dx: number, dy: number): PagerStep | null {
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? 1 : -1;
}
