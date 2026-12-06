import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { SelectBar } from "./SelectBar";
import { LibraryViewControls } from "./LibraryViewControls";
import { countKind } from "./emptyReason";
import type { LibraryResults } from "./useLibraryResults";

/** The top of the results tab, in either view: the title, a count that says what it counts, and the view switches. */
export function ResultsHeader({ results }: { results: LibraryResults }) {
  const { t } = useI18n();
  const { filters, scopeLimited, select } = results;
  const grid = useAppStore((s) => s.libraryView) === "grid";
  const kind = countKind({ filtered: Boolean(filters.activeQuery) || filters.favoritesOnly || filters.editedOnly, scopeLimited });
  const vars = { n: filters.totalVisible, all: filters.totalAll };
  return (
    <>
      <header className="library-stage__header">
        <h1 className="sr-only">{t("nav.library")}</h1>
        <span className="library-stage__meta">
          {kind === "filtered" ? t("gallery.totalFiltered", vars) : kind === "scope" ? t("gallery.totalScope", vars) : t("gallery.total", vars)}
        </span>
        {grid ? (
          <button type="button" className="library-controls__button library-select-toggle" aria-pressed={select.active}
            disabled={select.total === 0 && !select.active} onClick={select.active ? select.exit : select.enter}>{t("library.selectToggle")}</button>
        ) : null}
        <LibraryViewControls />
      </header>
      {grid && select.active ? <SelectBar results={results} /> : null}
    </>
  );
}
