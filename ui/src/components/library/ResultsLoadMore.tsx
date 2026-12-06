import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { GalleryLoadControls } from "../gallery/GalleryLoadControls";

/** "Load older" for the date grid, and for the favourites list which pages on its own cursor. */
export function ResultsLoadMore({ showSessions, favoritesOnly, query }: { showSessions: boolean; favoritesOnly: boolean; query: string }) {
  const { t } = useI18n();
  const historyNextCursor = useAppStore((s) => s.historyNextCursor);
  const historyLoadingOlder = useAppStore((s) => s.historyLoadingOlder);
  const favoriteHistoryNextCursor = useAppStore((s) => s.favoriteHistoryNextCursor);
  const favoriteHistoryLoadingOlder = useAppStore((s) => s.favoriteHistoryLoadingOlder);
  const loadOlderHistory = useAppStore((s) => s.loadOlderHistory);
  const loadOlderFavoriteHistory = useAppStore((s) => s.loadOlderFavoriteHistory);
  return (
    <GalleryLoadControls
      showSessions={showSessions}
      favoritesOnly={favoritesOnly}
      query={query}
      historyNextCursor={historyNextCursor}
      favoriteHistoryNextCursor={favoriteHistoryNextCursor}
      historyLoadingOlder={historyLoadingOlder}
      favoriteHistoryLoadingOlder={favoriteHistoryLoadingOlder}
      onLoadOlder={() => void loadOlderHistory()}
      onLoadOlderFavorites={() => void loadOlderFavoriteHistory()}
      t={t}
    />
  );
}
