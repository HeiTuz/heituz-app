import { useCallback, useMemo } from "react";
import type { GenerateItem } from "../../types";
import { getGalleryItemKey, uniqueGalleryItems } from "../../lib/galleryNavigation";
import { useWorkTarget } from "../../store/workTarget";
import { useLibrarySelection } from "./useLibrarySelection";
import type { GroupBy, useResultFilters } from "./useResultFilters";

type Filters = ReturnType<typeof useResultFilters>;

/**
 * The results as one flat list in the order the grid shows them (by date, or by session with the loose ones last), and which of
 * them is up in the viewer. Both views read this list, so the strip, the arrow keys and the grid agree on what is "next".
 */
export function useResultView(groupBy: GroupBy, filters: Filters) {
  const { dateGroups, visibleSessionGroups, visibleLoose } = filters;
  const items = useMemo<GenerateItem[]>(() => groupBy === "session"
    ? uniqueGalleryItems([...visibleSessionGroups.flatMap((group) => group.items), ...visibleLoose])
    : dateGroups.flatMap(([, group]) => group), [groupBy, dateGroups, visibleSessionGroups, visibleLoose]);
  const keys = useMemo(() => items.map(getGalleryItemKey), [items]);
  // The result the user picked here is offered to the other screens as the work target; nothing takes it until the user says so (the shell's chip asks).
  const offer = useCallback((key: string) => {
    const picked = items.find((item) => getGalleryItemKey(item) === key);
    if (picked) useWorkTarget.getState().offerTarget(picked, "library");
  }, [items]);
  const selection = useLibrarySelection("results", keys, offer);
  return { ...selection, items, current: selection.index >= 0 ? items[selection.index]! : null };
}
