import type { MouseEvent, ReactNode } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { useI18n } from "../../i18n";
import { resultsText } from "../../i18n/uiResults";
import { GalleryImageTile } from "../GalleryImageTile";
import { isTrashable } from "./selectModel";
import type { LibraryResults } from "./useLibraryResults";

const editedLabelOf = (counts: ReadonlyMap<string, number>, filename: string | undefined, locale: Parameters<typeof resultsText>[0]): string | null => {
  const n = filename ? counts.get(filename) : undefined;
  return n ? resultsText(locale, "editedChip", { n }) : null;
};

/** Draws one tile of the results grid; the date grid and the by-session lists both call it. A click selects a tile, opening it takes a double click (see tileGesture.ts). */
export type RenderTile = (item: GenerateItem, keyPrefix: string, idx: number) => ReactNode;

export function useResultTiles({ scroll, favorites, view, select, filters }: LibraryResults): RenderTile {
  const { t, locale } = useI18n();
  const setView = useAppStore((s) => s.setLibraryView);
  const focusReturn = useAppStore((s) => s.libraryFocusReturn);
  const settleFocus = useAppStore((s) => s.settleLibraryFocus);
  const trashHistoryItem = useAppStore((s) => s.trashHistoryItem);
  const { itemRefs, scrollRef, lazyTiles } = scroll;
  const { favoritePending, toggleFavorite } = favorites;

  async function handleDelete(item: GenerateItem, e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    const deletedKey = getGalleryItemKey(item);
    await trashHistoryItem(item);
    delete itemRefs.current[deletedKey];
    window.requestAnimationFrame(() => scrollRef.current?.focus());
  }

  return (item, keyPrefix) => {
    const itemKey = getGalleryItemKey(item);
    const key = `${keyPrefix}-${itemKey}`;
    const setItemRef = (node: HTMLElement | null) => {
      itemRefs.current[itemKey] = node;
      lazyTiles.register(itemKey, node);
    };
    if (lazyTiles.supported && !lazyTiles.visibleKeys.has(itemKey)) {
      return <div ref={setItemRef} key={key} className="gallery__tile-wrap" data-gallery-lazy-key={itemKey}
        style={{ aspectRatio: "1 / 1" }} aria-hidden="true" />;
    }
    return (
      <GalleryImageTile key={key} item={item} active={itemKey === view.key} picked={view.picked && itemKey === view.key} itemRef={setItemRef}
        onSelect={() => view.select(itemKey)} onOpen={() => { view.select(itemKey); setView("viewer"); }}
        restoreFocus={focusReturn && itemKey === view.key} onFocusRestored={settleFocus}
        onDelete={(target, e) => void handleDelete(target, e)} onToggleFavorite={toggleFavorite}
        select={{ active: select.active, checked: select.picked.has(itemKey), selectable: isTrashable(item), onToggle: () => select.toggle(itemKey),
          onModifierClick: () => select.enterWith([view.key, itemKey]) }}
        favoriteBusy={Boolean(item.filename && favoritePending.has(item.filename))}
        editedLabel={editedLabelOf(filters.editedCounts, item.filename, locale)} t={t} />
    );
  };
}
