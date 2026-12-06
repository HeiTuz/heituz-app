import { useCallback, type KeyboardEvent } from "react";
import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { confirmPermanentDelete, revokePermanentDeleteGrant } from "../../lib/permanentDeleteConfirm";
import { trashHistoryItemsImpl } from "../../store/storeHistoryBatchImpl";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { deleteIntent, type DeleteIntent } from "./deleteKeys";
import { isTrashable, neighbourKey } from "./selectModel";
import type { LibraryResults } from "./useLibraryResults";

/**
 * Deleting from the results tab: one result to the app trash (with the Undo toast), several at once (one Undo for all), or one
 * result for good after the app's own question. The selection then moves to the neighbour, and in the grid the keyboard focus
 * follows it, so a run of Delete presses walks through the list.
 */
export function useLibraryDelete({ view, scroll, select }: LibraryResults) {
  const trashHistoryItem = useAppStore((s) => s.trashHistoryItem);
  const deletePermanently = useAppStore((s) => s.permanentlyDeleteHistoryItemByShortcut);
  const { items, select: pick } = view;

  const remove = useCallback(async (targets: readonly GenerateItem[], permanent: boolean) => {
    const wanted = targets.filter(isTrashable);
    if (wanted.length === 0) return;
    const removed = new Set(wanted.map(getGalleryItemKey));
    const next = neighbourKey(items.map(getGalleryItemKey), removed);
    if (permanent) {
      const filename = wanted[0]!.filename!;
      if (!await confirmPermanentDelete(filename)) return;
      try { await deletePermanently(wanted[0]!); } finally { revokePermanentDeleteGrant(filename); }
    } else if (wanted.length === 1) {
      await trashHistoryItem(wanted[0]!);
    } else {
      await trashHistoryItemsImpl(wanted, useAppStore.setState, useAppStore.getState);
    }
    const left = useAppStore.getState().history;
    if (wanted.every((item) => left.some((h) => h.filename === item.filename))) return;
    select.clear();
    if (!next) return;
    pick(next);
    window.requestAnimationFrame(() => {
      const tile = scroll.itemRefs.current[next]?.querySelector<HTMLElement>(".gallery__tile");
      (tile ?? scroll.scrollRef.current)?.focus();
    });
  }, [items, pick, scroll, select, trashHistoryItem, deletePermanently]);

  const pickedItems = useCallback(() => items.filter((item) => select.picked.has(getGalleryItemKey(item))), [items, select.picked]);

  /** Delete and Backspace on a thumbnail (or on the grid itself): the focused tile, or in Select mode the picked ones. */
  const onGridKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    const intent: DeleteIntent | null = deleteIntent(event);
    const target = event.target as HTMLElement;
    if (!intent || (target !== event.currentTarget && !target.closest(".gallery__tile"))) return;
    event.preventDefault();
    const picked = pickedItems();
    if (intent === "trash" && select.active && picked.length > 0) { void remove(picked, false); return; }
    const key = target.closest("[data-library-key]")?.getAttribute("data-library-key") ?? view.key;
    const item = items.find((candidate) => getGalleryItemKey(candidate) === key);
    if (item) void remove([item], intent === "permanent");
  }, [items, pickedItems, remove, select.active, view.key]);

  return { remove, pickedItems, onGridKeyDown };
}
