import { useCallback, useEffect, useMemo, useState } from "react";
import type { GenerateItem } from "../../types";
import { escapeLeavesSelect, selectableKeys, toggleKey } from "./selectModel";

/**
 * The results grid's Select mode: while it is on, a tile toggles instead of opening, and the picks are kept by tile key. A pick
 * whose result left the list (trashed, filtered out) is dropped from the count. Escape leaves the mode, unless a dialog is open.
 */
export function useSelectMode(items: readonly GenerateItem[]) {
  const [active, setActive] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const keys = useMemo(() => selectableKeys(items), [items]);
  const picked = useMemo<ReadonlySet<string>>(() => {
    const live = new Set(keys);
    return new Set([...chosen].filter((key) => live.has(key)));
  }, [chosen, keys]);
  const exit = useCallback(() => { setActive(false); setChosen(new Set()); }, []);
  const toggle = useCallback((key: string) => setChosen((current) => toggleKey(current, key)), []);
  const selectAll = useCallback(() => setChosen(new Set(keys)), [keys]);
  const clear = useCallback(() => setChosen(new Set()), []);
  const enter = useCallback(() => setActive(true), []);
  /** Starts selecting with these already picked (a Ctrl, Cmd or Shift click on a tile: the tile that was up and the one clicked). */
  const enterWith = useCallback((picks: ReadonlyArray<string | null>) => {
    setActive(true);
    setChosen(new Set(picks.filter((key): key is string => key !== null)));
  }, []);
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (!escapeLeavesSelect(event)) return;
      event.preventDefault();
      exit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, exit]);
  return { active, picked, total: keys.length, allPicked: keys.length > 0 && picked.size === keys.length, enter, enterWith, exit, toggle, selectAll, clear };
}
