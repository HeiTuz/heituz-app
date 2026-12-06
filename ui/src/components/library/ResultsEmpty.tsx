import type { ReactNode } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { resultsText } from "../../i18n/uiResults";
import { navigateTo } from "../../lib/navigate";
import { Button, EmptyState } from "../ui";
import { emptyReason } from "./emptyReason";
import type { LibraryResults } from "./useLibraryResults";

/** One state of the list: a title, what to do next, and the way the screen reader hears it (a wait is polite, a failure is an alert). */
function Note({ title, description, actions, role }: { title: string; description?: string; actions?: ReactNode; role?: "status" | "alert" }) {
  return (
    <div className="library-empty" role={role} aria-live={role === "status" ? "polite" : undefined}>
      <EmptyState compact title={title} description={description} actions={actions} headingLevel={2} />
    </div>
  );
}

/**
 * What the results tab says when the list has nothing to show: still loading, failed to load, or empty. An empty list says why
 * (nothing made yet, a filter, the session range) and has a button that leads out of it: the create screen when nothing was made
 * at all, and the way to lift a filter or the range when one of those caused it.
 */
export function ResultsEmpty({ results }: { results: LibraryResults }) {
  const { t, locale } = useI18n();
  const setGalleryScope = useAppStore((s) => s.setGalleryScope);
  const historyLoadStatus = useAppStore((s) => s.historyLoadStatus ?? "idle");
  const hydrateHistory = useAppStore((s) => s.hydrateHistory);
  const { groupBy, sessions, filters, scopeLimited } = results;
  const retry = (run: () => void) => <Button onClick={run}>{t("gallery.retry")}</Button>;
  if (groupBy === "date" && historyLoadStatus === "loading") return <Note role="status" title={t("common.loading")} />;
  if (groupBy === "date" && historyLoadStatus === "error") return <Note role="alert" title={t("gallery.historyLoadFailed")} actions={retry(hydrateHistory)} />;
  if (groupBy === "session" && sessions.loading) return <Note role="status" title={t("gallery.sessionLoading")} />;
  if (groupBy === "session" && sessions.error) return <Note role="alert" title={t("gallery.sessionLoadFailed")} actions={retry(sessions.retry)} />;
  const reason = emptyReason({ hasAny: filters.hasAny, rangeHasAny: filters.rangeHasAny, query: filters.activeQuery, favoritesOnly: filters.favoritesOnly, editedOnly: filters.editedOnly, scopeLimited, bySession: groupBy === "session" });
  if (reason === "none") {
    return <Note title={t("gallery.emptyAll")} description={resultsText(locale, "emptyBody")}
      actions={<Button variant="primary" onClick={() => navigateTo("classic")}>{t("nav.create")}</Button>} />;
  }
  const text = { filter: t("gallery.noResults"), favorites: t("gallery.emptyFavorites"), edited: resultsText(locale, "editedEmpty"),
    scope: t("gallery.empty.currentSession"), sessions: t("gallery.emptySessions") }[reason];
  const reset = reason === "scope" ? { label: t("gallery.scope.all"), run: () => setGalleryScope("all") }
    : reason === "filter" || reason === "favorites" || reason === "edited" ? { label: t("gallery.resetFilters"), run: filters.clearFilters } : null;
  return <Note title={text} actions={reset ? <Button onClick={reset.run}>{reset.label}</Button> : undefined} />;
}
