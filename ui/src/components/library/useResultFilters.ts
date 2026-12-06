import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { dateBucket } from "../../lib/galleryUtils";
import { editedVersionCounts, isEditedVersion, isGalleryVisibleItem, uniqueGalleryItems } from "../../lib/galleryNavigation";
import { useI18n } from "../../i18n";
import type { GallerySessionGroup } from "../gallery/GallerySessionGroups";

export type GroupBy = "date" | "session";

function matchingItems(galleryHistory: GenerateItem[], query: string, favoritesOnly: boolean): GenerateItem[] {
  const q = query.trim().toLowerCase().normalize("NFC");
  return galleryHistory.filter((h) => {
    if (favoritesOnly && !h.isFavorite) return false;
    if (!q) return true;
    return (
      (h.prompt ?? "").toLowerCase().normalize("NFC").includes(q) ||
      (h.filename ?? "").toLowerCase().normalize("NFC").includes(q)
    );
  });
}

function groupByDate(items: GenerateItem[], locale: string): Array<[string, GenerateItem[]]> {
  const map = new Map<string, GenerateItem[]>();
  for (const item of items) {
    const key = dateBucket(item.createdAt, locale);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(item);
  }
  return Array.from(map.entries());
}

/** The edited versions the history holds (listed apart from the originals) and how many each original has. */
function useEditedVersions(history: readonly GenerateItem[]) {
  const editedHistory = useMemo(() => uniqueGalleryItems(history.filter(isEditedVersion)), [history]);
  const editedCounts = useMemo(() => editedVersionCounts(history), [history]);
  return { editedHistory, editedCounts };
}

/** What the left panel filters by, and the lists the stage shows after those filters. */
export function useResultFilters(groupBy: GroupBy, sessionGroups: GallerySessionGroup[], loose: GenerateItem[]) {
  const { locale } = useI18n();
  const history = useAppStore((s) => s.history);
  const loadFavoriteHistory = useAppStore((s) => s.loadFavoriteHistory);
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  // Edited versions are not listed with the originals; the "edited" filter lists them, and an original says how many it has. Memory only.
  const [editedOnlyChoice, setEditedOnly] = useState(false);
  const galleryHistory = useMemo(() => uniqueGalleryItems(history.filter(isGalleryVisibleItem)), [history]);
  const { editedHistory, editedCounts } = useEditedVersions(history);
  // The by-session list is the server's and has no edited versions, so the choice only takes effect in the date view.
  const editedOnly = editedOnlyChoice && groupBy === "date";

  useEffect(() => {
    if (groupBy === "session" || !favoritesOnly) return;
    void loadFavoriteHistory();
  }, [groupBy, favoritesOnly, loadFavoriteHistory]);

  const filtered = useMemo(() => matchingItems(editedOnly ? editedHistory : galleryHistory, query, favoritesOnly), [editedOnly, editedHistory, galleryHistory, query, favoritesOnly]);

  const visibleSessionGroups = useMemo(() => {
    if (!favoritesOnly) return sessionGroups;
    return sessionGroups
      .map((group) => ({ ...group, items: group.items.filter((item) => item.isFavorite) }))
      .filter((group) => group.items.length > 0);
  }, [sessionGroups, favoritesOnly]);

  const visibleLoose = useMemo(() => (favoritesOnly ? loose.filter((item) => item.isFavorite) : loose), [loose, favoritesOnly]);

  const dateGroups = useMemo(() => groupByDate(filtered, locale), [filtered, locale]);

  const clearFilters = useCallback(() => { setQuery(""); setFavoritesOnly(false); setEditedOnly(false); }, []);
  const hasAny = galleryHistory.length > 0 || sessionGroups.length > 0 || loose.length > 0;

  const sessionCount = sessionGroups.reduce((a, g) => a + g.items.length, 0) + loose.length;
  const totalVisible = groupBy === "session"
    ? visibleSessionGroups.reduce((a, g) => a + g.items.length, 0) + visibleLoose.length
    : filtered.length;
  // The search box is off in the session view and its list ignores the text, so only the date view has a text filter in effect.
  const activeQuery = groupBy === "session" ? "" : query.trim();
  // Every result the current view could list before any filter: the session page in the session view, the history in the other.
  const totalAll = groupBy === "session" ? sessionCount : galleryHistory.length;

  return {
    query, setQuery, favoritesOnly, setFavoritesOnly, editedOnly, setEditedOnly, editedCounts, hasEdited: editedHistory.length > 0,
    galleryHistory, filtered, visibleSessionGroups, visibleLoose, dateGroups, totalVisible, clearFilters, hasAny,
    activeQuery, totalAll, rangeHasAny: groupBy === "session" ? sessionCount > 0 : galleryHistory.length > 0,
  };
}
