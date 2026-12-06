import { useCallback, useRef } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { LibraryTab } from "../../types";
import { resolveSelection, stepIndex, type StripMove } from "./filmstrip";

/**
 * Which item of a tab's list is up in the viewer. The choice is kept in the store under the tab, so switching tabs and coming
 * back keeps the place; with nothing chosen yet it is the first (newest) item, and `picked` says nobody chose it (a phone shows the
 * choice with a ring and a check, which the default would only confuse). A choice that is no longer in the list (a filter
 * hid it, it was deleted) shows the item now at its old place and is kept, so lifting the filter brings the original back.
 * A pick the user makes is told to `onPick`, so the screen can offer that result as the thing to work on elsewhere.
 */
export function useLibrarySelection(tab: Exclude<LibraryTab, "trash">, keys: readonly string[], onPick?: (key: string) => void) {
  const chosen = useAppStore((s) => s.librarySelection[tab]);
  const setChosen = useAppStore((s) => s.setLibrarySelection);
  const lastIndex = useRef(0);
  const index = resolveSelection(keys, chosen, lastIndex.current);
  if (index >= 0) lastIndex.current = index;
  // `onPick` hears only the user's own choices (a tile, the strip, the arrow keys), not the library's way of starting on the studio's result.
  const select = useCallback((key: string) => { setChosen(tab, key); onPick?.(key); }, [setChosen, tab, onPick]);
  const move = useCallback((how: StripMove) => {
    const next = stepIndex(index, keys.length, how);
    if (next >= 0 && next !== index) { setChosen(tab, keys[next]!); onPick?.(keys[next]!); }
  }, [index, keys, setChosen, tab, onPick]);
  return { index, key: index >= 0 ? keys[index]! : null, picked: index >= 0 && chosen !== null, count: keys.length, select, move };
}
