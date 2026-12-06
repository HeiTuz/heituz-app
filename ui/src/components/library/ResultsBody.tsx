import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { GalleryDateGrid } from "../gallery/GalleryDateGrid";
import { GallerySessionGroups } from "../gallery/GallerySessionGroups";
import { ResultsEmpty } from "./ResultsEmpty";
import { ResultsLoadMore } from "./ResultsLoadMore";
import type { LibraryResults } from "./useLibraryResults";
import type { RenderTile } from "./useResultTiles";

interface BodyProps { readonly results: LibraryResults; readonly renderTile: RenderTile }

function SessionsBody({ results, renderTile }: BodyProps) {
  const { t } = useI18n();
  const setGalleryScope = useAppStore((s) => s.setGalleryScope);
  const { sessions, filters } = results;
  // The wait and the failure of the by-session list are said by the same component as the empty list's (ResultsEmpty).
  if (sessions.loading || sessions.error) return <ResultsEmpty results={results} />;
  return <>
    {sessions.truncated ? <div className="gallery__limit-notice" role="status">{t("gallery.sessionLimitNotice", { count: 500 })}</div> : null}
    <GallerySessionGroups groups={filters.visibleSessionGroups} loose={filters.visibleLoose} favoritesOnly={filters.favoritesOnly}
      galleryScope={results.activeScope} setGalleryScope={setGalleryScope} renderTile={renderTile} t={t} />
    <ResultsLoadMore showSessions favoritesOnly={filters.favoritesOnly} query={filters.query} />
  </>;
}

function DateBody({ results, renderTile }: BodyProps) {
  const { t } = useI18n();
  const { filters, scroll, view } = results;
  if (filters.filtered.length === 0) {
    return <>
      <ResultsEmpty results={results} />
      <ResultsLoadMore showSessions={false} favoritesOnly={filters.favoritesOnly} query={filters.query} />
    </>;
  }
  const localizeBucket = (key: string): string =>
    key === "earlier" || key === "today" || key === "yesterday" || key === "thisWeek" ? t(`gallery.${key}`) : key;
  return <>
    <GalleryDateGrid dateGroups={filters.dateGroups} selectedKey={view.key}
      scrollElement={scroll.scrollElement} localizeBucket={localizeBucket} renderTile={renderTile} />
    <ResultsLoadMore showSessions={false} favoritesOnly={filters.favoritesOnly} query={filters.query} />
  </>;
}

/** The list under the stage header: the by-session groups or the date grid, with their loading, error and empty states. */
export function ResultsBody({ results, renderTile }: BodyProps) {
  return results.groupBy === "session"
    ? <SessionsBody results={results} renderTile={renderTile} />
    : <DateBody results={results} renderTile={renderTile} />;
}
