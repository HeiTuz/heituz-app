/**
 * The photos a styles run sends (A6): the picked one first, then the photos marked as the same person, in the order they were marked,
 * never more than the selected model takes. Generic over the photo record so it stays a pure function.
 */
export function photosToSend<T extends { readonly id: string }>(picked: T, companions: readonly T[], limit: number): T[] {
  return [picked, ...companions.filter((photo) => photo.id !== picked.id)].slice(0, Math.max(1, limit));
}
