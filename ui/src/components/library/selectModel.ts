import type { GenerateItem } from "../../types";
import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { insideDialog } from "../../lib/insideDialog";

/** A result can be trashed when it is a file of its own; an entry without a file cannot. */
export const isTrashable = (item: GenerateItem): boolean => Boolean(item.filename) && !item.canvasVersion;

/** The keys of every result in the list that select mode can pick. */
export const selectableKeys = (items: readonly GenerateItem[]): string[] => items.filter(isTrashable).map(getGalleryItemKey);

/** Escape ends Select mode, unless something else already took the key or a dialog or menu that is open holds it for itself. */
export function escapeLeavesSelect(event: { readonly key: string; readonly defaultPrevented: boolean; readonly target: EventTarget | null }): boolean {
  return event.key === "Escape" && !event.defaultPrevented && !insideDialog(event.target);
}

/** The set with `key` flipped; the old set is left as it was. */
export function toggleKey(selected: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** The key to move to when `removed` leaves the list: the next one that stays, else the closest one before. Null when nothing stays. */
export function neighbourKey(keys: readonly string[], removed: ReadonlySet<string>): string | null {
  const first = keys.findIndex((key) => removed.has(key));
  if (first < 0) return null;
  return keys.slice(first + 1).find((key) => !removed.has(key)) ?? keys.slice(0, first).reverse().find((key) => !removed.has(key)) ?? null;
}
