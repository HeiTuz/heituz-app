import { useCallback, useMemo, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { AgentImageHandle } from "./agentTypes";

/**
 * Results the user moved to the trash from this screen. The server keeps a conversation's results in a list of its own
 * that has no way to drop one, so the screen leaves them out for as long as the library does not have them either: undoing
 * the trash brings the result back here too. The memory lasts as long as the screen; after a reload a trashed result
 * shows as a missing picture.
 */
export function useAgentRemovedResults() {
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const history = useAppStore((state) => state.history);
  const gone = useMemo(() => {
    if (removed.size === 0) return removed;
    const kept = new Set(history.map((entry) => entry.filename));
    return new Set([...removed].filter((filename) => !kept.has(filename)));
  }, [history, removed]);
  const markRemoved = useCallback((image: AgentImageHandle) => {
    setRemoved((current) => new Set(current).add(image.filename));
  }, []);
  const isRemoved = useCallback((image: AgentImageHandle) => gone.has(image.filename), [gone]);
  return { isRemoved, markRemoved, anyRemoved: gone.size > 0 };
}
