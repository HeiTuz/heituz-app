import { useSyncExternalStore } from "react";

export const RECENT_COMMANDS_KEY = "imggen2.nodeStudio.recentCommands";
export const RECENT_COMMANDS_LIMIT = 5;

/** Puts `type` at the front, drops duplicates, truncates to `limit`. */
export function pushRecentCommand(list: readonly string[], type: string, limit = RECENT_COMMANDS_LIMIT): string[] {
  return [type, ...list.filter((item) => item !== type)].slice(0, limit);
}

type RecentStorage = Pick<Storage, "getItem" | "setItem">;

const listeners = new Set<() => void>();
let memoryList: string[] | null = null;
const NO_RECENT: readonly string[] = [];

function defaultStorage(): RecentStorage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

/** Reads the persisted list; never throws. Non-array JSON or non-string entries are ignored. */
export function readRecentCommandTypes(storage?: RecentStorage): string[] {
  const store = storage ?? defaultStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(RECENT_COMMANDS_KEY);
    if (raw == null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string").slice(0, RECENT_COMMANDS_LIMIT);
  } catch {
    return [];
  }
}

/** Records a command type: read, push, persist (best-effort), notify subscribers. */
export function recordRecentCommandType(type: string, storage?: RecentStorage): string[] {
  const store = storage ?? defaultStorage();
  // The app keeps its own list once loaded, so a failed write does not drop earlier entries.
  const current = storage ? readRecentCommandTypes(storage) : memoryList ?? readRecentCommandTypes();
  const next = pushRecentCommand(current, type);
  memoryList = next;
  if (store) {
    try {
      store.setItem(RECENT_COMMANDS_KEY, JSON.stringify(next));
    } catch {
      // Persistence failure is non-fatal: the in-memory list is still updated.
    }
  }
  emit();
  return next;
}

function subscribe(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  return () => { listeners.delete(onStoreChange); };
}

function snapshot(): readonly string[] {
  if (memoryList === null) memoryList = readRecentCommandTypes();
  return memoryList;
}

/** Subscribes the module-level in-memory list (initialized once from storage). */
export function useRecentCommandTypes(): readonly string[] {
  return useSyncExternalStore(subscribe, snapshot, () => NO_RECENT);
}
