import { useCallback, useRef } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { LibraryResults } from "./useLibraryResults";

/**
 * Older results for the end of the strip. History arrives in pages, so the strip asks for the next page when its last thumbnail
 * comes into view, once per list length: a page that fails to arrive does not trigger a retry loop, and the button in the strip's
 * bar is the way to try again. The same paging rules as the grid's "load older": available in date view, including while searching.
 */
export function useLoadOlder({ groupBy, filters, view }: LibraryResults) {
  const favoritesOnly = filters.favoritesOnly;
  const cursor = useAppStore((s) => (favoritesOnly ? s.favoriteHistoryNextCursor : s.historyNextCursor));
  const loading = useAppStore((s) => (favoritesOnly ? s.favoriteHistoryLoadingOlder : s.historyLoadingOlder));
  const load = useAppStore((s) => (favoritesOnly ? s.loadOlderFavoriteHistory : s.loadOlderHistory));
  const more = groupBy === "date" && cursor !== null;
  const askedAt = useRef(-1);
  const count = view.count;
  const onReachEnd = useCallback(() => {
    if (!more || loading || askedAt.current === count) return;
    askedAt.current = count;
    void load();
  }, [more, loading, count, load]);
  return { more, loading, onReachEnd, loadNow: () => void load() };
}
