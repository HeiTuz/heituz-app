import { useState } from "react";
import { selectCurrentSessionId, useAppStore } from "../../store/useAppStore";
import { useGallerySessions } from "./useGallerySessions";
import { useResultFilters, type GroupBy } from "./useResultFilters";
import { useFavoriteToggle } from "./useFavoriteToggle";
import { useGalleryScrollMemory } from "./useGalleryScrollMemory";
import { useResultView } from "./useResultView";
import { useSelectMode } from "./useSelectMode";
import { useStorageNotice } from "./useStorageNotice";

/** Everything the results tab needs: its filters and lists, the by-session page, the viewer's item, the scroll memory, favourites and storage. */
export function useLibraryResults() {
  const galleryScope = useAppStore((s) => s.galleryScope);
  const currentSessionId = useAppStore(selectCurrentSessionId);
  const [groupBy, setGroupBy] = useState<GroupBy>("date");
  // An imported result can have no current session. In that case the session
  // query already reads everything, so the visible range must also say "all".
  const activeScope: typeof galleryScope = galleryScope === "current-session" && currentSessionId ? "current-session" : "all";
  const sessions = useGallerySessions(groupBy === "session", activeScope === "current-session" ? currentSessionId : undefined);
  const filters = useResultFilters(groupBy, sessions.groups, sessions.loose);
  const { visibleSessionGroups, visibleLoose, dateGroups, totalVisible } = filters;
  const view = useResultView(groupBy, filters);
  const scroll = useGalleryScrollMemory(
    `${groupBy}:${totalVisible}:${dateGroups.length}:${visibleSessionGroups.length}:${visibleLoose.length}`, view.key,
  );
  const select = useSelectMode(view.items);
  const favorites = useFavoriteToggle(sessions.setGroups, sessions.setLoose);
  const storage = useStorageNotice();
  // The range only narrows the by-session list, and only once some result belongs to a session.
  const scopeLimited = groupBy === "session" && activeScope === "current-session";
  return { groupBy, setGroupBy, currentSessionId, activeScope, scopeLimited, sessions, filters, view, scroll, select, favorites, storage };
}

export type LibraryResults = ReturnType<typeof useLibraryResults>;
