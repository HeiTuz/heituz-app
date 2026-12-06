import { useEffect, useState } from "react";
import type { GenerateItem } from "../../types";
import { getHistoryGrouped } from "../../lib/api";
import { historyRemoval } from "../../lib/historyRemoval";
import { isGalleryVisibleItem, uniqueGalleryItems } from "../../lib/galleryNavigation";
import type { GallerySessionGroup } from "../gallery/GallerySessionGroups";
import { toItem } from "./galleryHistoryItem";

const SESSION_PAGE_LIMIT = 500;

/** The by-session view loads its own page from the server; it only runs while that view is on screen. */
export function useGallerySessions(active: boolean, sessionId: string | null | undefined) {
  const [groups, setGroups] = useState<GallerySessionGroup[]>([]);
  const [loose, setLoose] = useState<GenerateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setGroups([]);
    setLoose([]);
    setLoading(true);
    setError(false);
    setTruncated(false);
    void (async () => {
      try {
        const page = await getHistoryGrouped({ limit: SESSION_PAGE_LIMIT, sessionId });
        if (cancelled) return;
        setTruncated(page.nextCursor !== null || page.total >= SESSION_PAGE_LIMIT);
        setGroups(
          page.sessions.map((s) => ({
            sessionId: s.sessionId,
            title: s.title ?? null,
            label: s.label ?? null,
            displayLabel: s.title || s.label || s.sessionId.slice(0, 8),
            items: uniqueGalleryItems(s.items.filter(isGalleryVisibleItem).map(toItem)),
          })).filter((group) => group.items.length > 0),
        );
        setLoose(uniqueGalleryItems(page.loose.filter(isGalleryVisibleItem).map(toItem)));
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, sessionId, retryCount]);

  // A file deleted from the viewer, the grid or the sequence list leaves these copies of the history too.
  useEffect(() => historyRemoval.subscribe((removed) => {
    const kept = (item: GenerateItem) => !item.filename || !removed.has(item.filename);
    setGroups((current) => current.map((group) => ({ ...group, items: group.items.filter(kept) })).filter((group) => group.items.length > 0));
    setLoose((current) => current.filter(kept));
  }), []);

  useEffect(() => historyRemoval.subscribeRestored(() => setRetryCount((value) => value + 1)), []);

  return { groups, loose, loading, error, truncated, setGroups, setLoose, retry: () => setRetryCount((value) => value + 1) };
}
