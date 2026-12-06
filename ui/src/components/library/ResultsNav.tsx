import type { ReactNode } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { resultsText } from "../../i18n/uiResults";
import { GalleryFilterTabs } from "../gallery/GalleryFilterTabs";
import type { LibraryResults } from "./useLibraryResults";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="library-field"><span className="library-field__label" aria-hidden="true">{label}</span>{children}</div>;
}

/** The left panel of the results tab: search, the favourites filter, the grouping and, for the by-session list, the range. */
export function ResultsNav({ results }: { results: LibraryResults }) {
  const { t, locale } = useI18n();
  const setGalleryScope = useAppStore((s) => s.setGalleryScope);
  const { groupBy, setGroupBy, currentSessionId, activeScope, filters } = results;
  const showSessions = groupBy === "session";
  return (
    <div className="library-filters">
      <input type="search" className="gallery__search" aria-label={t("gallery.searchPlaceholder")}
        placeholder={t("gallery.searchShort")} title={showSessions ? t("gallery.searchDisabledPlaceholder") : undefined}
        value={filters.query} onChange={(e) => filters.setQuery(e.target.value)} disabled={showSessions} />
      <Field label={t("gallery.favoriteFilterAria")}>
        <GalleryFilterTabs className="gallery__favorite-filter" ariaLabel={t("gallery.favoriteFilterAria")}
          value={filters.favoritesOnly ? "favorites" : "all"} onChange={(next) => filters.setFavoritesOnly(next === "favorites")}
          tabs={[{ value: "all", label: t("gallery.filterAll") }, { value: "favorites", label: t("gallery.filterFavorites") }]} />
      </Field>
      {/* Edited versions are listed apart from the originals; only the date view has them, and only once one was saved. */}
      {!showSessions && (filters.hasEdited || filters.editedOnly) ? (
        <Field label={resultsText(locale, "editedFilterLabel")}>
          <GalleryFilterTabs className="gallery__edited-filter" ariaLabel={resultsText(locale, "editedFilterAria")}
            value={filters.editedOnly ? "edited" : "all"} onChange={(next) => filters.setEditedOnly(next === "edited")}
            tabs={[{ value: "all", label: t("gallery.filterAll") }, { value: "edited", label: resultsText(locale, "editedFilterOnly") }]} />
        </Field>
      ) : null}
      <Field label={t("gallery.sortByAria")}>
        <GalleryFilterTabs className="gallery__group-toggle" ariaLabel={t("gallery.sortByAria")} value={groupBy} onChange={setGroupBy}
          tabs={[{ value: "date", label: t("gallery.sortByDate") }, { value: "session", label: t("gallery.sortBySession") }]} />
      </Field>
      {/* The range narrows the server read of the by-session list only; the date list is the whole history, so a choice there would do nothing. */}
      {showSessions ? (
        <Field label={t("gallery.scopeAria")}>
          <GalleryFilterTabs className="gallery__scope" ariaLabel={t("gallery.scopeAria")} value={activeScope} onChange={setGalleryScope}
            tabs={[{ value: "current-session", label: t("gallery.scope.current"), disabled: !currentSessionId },
              { value: "all", label: t("gallery.scope.all") }]} />
        </Field>
      ) : null}
    </div>
  );
}
