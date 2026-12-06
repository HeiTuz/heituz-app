/**
 * Where focus goes when the row that had it leaves the list (its conversation was deleted): the row that took its place,
 * else the one before it, else null for the list itself. Without this the focus falls to the page behind the drawer.
 */
export function rowAfterRemoval(before: readonly string[], removedId: string, after: readonly string[]): string | null {
  const index = before.indexOf(removedId);
  if (index < 0 || after.includes(removedId)) return null;
  const later = before.slice(index + 1).find((id) => after.includes(id));
  const earlier = before.slice(0, index).reverse().find((id) => after.includes(id));
  return later ?? earlier ?? null;
}
