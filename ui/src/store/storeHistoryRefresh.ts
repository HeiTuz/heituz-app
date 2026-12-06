import { getHistory } from "../lib/api";
import type { HistoryCursor } from "../lib/api-history";
import type { GenerateItem } from "../types";
import { HISTORY_LIMIT, mapHistoryItem } from "./storeHelpers";
import { whenHistoryHydrated } from "./storeHistoryImpl";
import { mergeFreshHistory } from "./storeInflightImpl";
import type { StoreGet, StoreSet } from "./storeTypes";

let pending: Promise<void> | null = null;

/** Restored files keep their original date, so find them outside the new-results `since` range. */
export async function refreshRestoredHistory(filename: string, set: StoreSet): Promise<void> {
  await whenHistoryHydrated();
  let cursor: HistoryCursor | undefined;
  do {
    const page = await getHistory({ limit: HISTORY_LIMIT, cursor });
    const restored = page.items.find((item) => item.filename === filename);
    if (restored) {
      mergeFreshHistory([mapHistoryItem(restored)], set);
      return;
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
}

/**
 * Brings in the results the server saved after the store's history was read: an import, a result another window or the CLI made.
 * The history is read once when the app starts and afterwards only follows this window's own generations, so a screen that lists
 * it asks for what is new when it opens, after the launch read has landed. Only newer results are added, and a request already
 * running is shared.
 */
export function refreshHistoryFromServer(set: StoreSet, get: StoreGet): Promise<void> {
  if (pending) return pending;
  pending = (async () => {
    try {
      await whenHistoryHydrated();
      if (get().historyLoadStatus === "error") {
        get().hydrateHistory();
        await whenHistoryHydrated();
        return;
      }
      set({ historyLoadStatus: "loading" });
      const lastKnown = get().history.reduce((max, item) => Math.max(max, item.createdAt ?? 0), 0);
      const incoming: GenerateItem[] = [];
      let cursor: HistoryCursor | undefined;
      do {
        const page = await getHistory({ limit: HISTORY_LIMIT, since: lastKnown, cursor });
        incoming.push(...page.items.map(mapHistoryItem));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      mergeFreshHistory(incoming, set);
      set({ historyLoadStatus: "idle" });
    } catch (err) {
      console.warn("[history] refresh failed:", err);
      set({ historyLoadStatus: "error" });
    } finally {
      pending = null;
    }
  })();
  return pending;
}
