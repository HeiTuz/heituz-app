import { useCallback, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { LibraryFilmstrip } from "./LibraryFilmstrip";
import { resultStripItem } from "./resultViewMedia";
import type { LibraryResults } from "./useLibraryResults";
import { useLoadOlder } from "./useLoadOlder";
import { MenuIcon } from "../icons/MenuIcons";

/** The strip under the results viewer: the current list, in the grid's order, with a way to bring in older results. */
export function ResultsStrip({ results, onKeyDown }: { results: LibraryResults; onKeyDown: (event: KeyboardEvent) => void }) {
  const { t } = useI18n();
  const { view } = results;
  const older = useLoadOlder(results);
  const { items, select } = view;
  const itemAt = useCallback((i: number) => resultStripItem(items[i]!, getGalleryItemKey(items[i]!)), [items]);
  const onSelect = useCallback((i: number) => select(getGalleryItemKey(items[i]!)), [items, select]);
  const label = t(older.loading ? "gallery.loadingOlder" : "gallery.loadOlder");
  const tail = older.more
    ? <button type="button" className="library-strip__more" disabled={older.loading} onClick={older.loadNow} aria-label={label} title={label}>
      <MenuIcon name={older.loading ? "more" : "plus"} />
    </button>
    : null;
  return <LibraryFilmstrip count={view.count} itemAt={itemAt} index={view.index} onSelect={onSelect} onReachEnd={older.onReachEnd}
    tail={tail} onKeyDown={onKeyDown} />;
}
