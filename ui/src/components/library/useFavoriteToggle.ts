import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import type { GallerySessionGroup } from "../gallery/GallerySessionGroups";

/** Toggles a favourite on the server and in the by-session lists this screen keeps; one toggle per file at a time. */
export function useFavoriteToggle(
  setSessionGroups: Dispatch<SetStateAction<GallerySessionGroup[]>>,
  setLoose: Dispatch<SetStateAction<GenerateItem[]>>,
) {
  const toggleGalleryFavorite = useAppStore((s) => s.toggleGalleryFavorite);
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const favoritePendingRef = useRef(new Set<string>());

  async function toggleFavorite(item: GenerateItem): Promise<void> {
    const filename = item.filename;
    if (!filename || favoritePendingRef.current.has(filename)) return;
    favoritePendingRef.current.add(filename);
    setPending(new Set(favoritePendingRef.current));
    try {
      const isFavorite = await toggleGalleryFavorite(item);
      if (isFavorite === null) return;
      setSessionGroups((groups) => groups.map((group) => ({
        ...group,
        items: group.items.map((entry) => entry.filename === filename ? { ...entry, isFavorite } : entry),
      })));
      setLoose((items) => items.map((entry) => entry.filename === filename ? { ...entry, isFavorite } : entry));
    } finally {
      favoritePendingRef.current.delete(filename);
      setPending(new Set(favoritePendingRef.current));
    }
  }

  return { favoritePending: pending, toggleFavorite };
}
