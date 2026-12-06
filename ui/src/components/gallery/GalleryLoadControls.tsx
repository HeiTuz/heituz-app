import type { HistoryCursor } from "../../lib/api";
import { InfoTip } from "../controls/InfoTip";

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

type GalleryLoadControlsProps = {
  showSessions: boolean;
  favoritesOnly: boolean;
  query: string;
  historyNextCursor: HistoryCursor | null;
  favoriteHistoryNextCursor: HistoryCursor | null;
  historyLoadingOlder: boolean;
  favoriteHistoryLoadingOlder: boolean;
  onLoadOlder: () => void;
  onLoadOlderFavorites: () => void;
  t: TranslateFn;
};

export function GalleryLoadControls({
  showSessions,
  favoritesOnly,
  query,
  historyNextCursor,
  favoriteHistoryNextCursor,
  historyLoadingOlder,
  favoriteHistoryLoadingOlder,
  onLoadOlder,
  onLoadOlderFavorites,
  t,
}: GalleryLoadControlsProps) {
  if (showSessions) {
    return (
      <div className="gallery__load-more gallery__load-more--hint">
        <InfoTip label={t("gallery.sortBySession")}>{t("gallery.sessionPaginationHint")}</InfoTip>
      </div>
    );
  }
  const cursor = favoritesOnly ? favoriteHistoryNextCursor : historyNextCursor;
  if (!cursor) return null;
  const loading = favoritesOnly ? favoriteHistoryLoadingOlder : historyLoadingOlder;
  const load = favoritesOnly ? onLoadOlderFavorites : onLoadOlder;
  const label = favoritesOnly
    ? t(loading ? "gallery.loadingOlderFavorites" : "gallery.loadOlderFavorites")
    : t(loading ? "gallery.loadingOlder" : "gallery.loadOlder");
  return (
    <>
      {query.trim() ? (
        <div className="gallery__load-more gallery__load-more--hint" role="status">
          {t("gallery.searchPaginationHint")}
        </div>
      ) : null}
      <div className="gallery__load-more">
        <button type="button" onClick={load} disabled={loading}>{label}</button>
      </div>
    </>
  );
}
