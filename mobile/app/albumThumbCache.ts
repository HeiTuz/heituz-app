export const MAX_THUMB_CACHE = 200;
export const MAX_THUMB_CONCURRENCY = 6;
const EMPTY_EVICTED: readonly string[] = [];

export type ThumbStore = {
  thumbs: Map<string, string>;
  failed: Set<string>;
  visible: Set<string>;
  photoIds: Set<string>;
  inflight: Set<string>;
  thumbToken: Map<string, number>;
  thumbSerial: number;
  thumbListeners: Map<string, Set<() => void>>;
  dirtyThumbs: Set<string>;
  thumbFlushQueued: boolean;
  thumbEmitQueued: boolean;
};

export function touchThumb(store: ThumbStore, id: string): void {
  const uri = store.thumbs.get(id);
  if (uri === undefined) return;
  store.thumbs.delete(id);
  store.thumbs.set(id, uri);
}

function evictNonVisible<V>(entries: Map<string, V> | Set<string>, visible: ReadonlySet<string>, limit: number, out?: string[]): string[] {
  const evicted = out ?? [];
  if (entries.size <= limit) return evicted;
  for (const id of entries.keys()) {
    if (entries.size <= limit) break;
    if (visible.has(id)) continue;
    entries.delete(id);
    evicted.push(id);
  }
  return evicted;
}

export function setCachedThumb(store: ThumbStore, id: string, uri: string): readonly string[] {
  store.thumbs.delete(id);
  store.thumbs.set(id, uri);
  return store.thumbs.size <= MAX_THUMB_CACHE ? EMPTY_EVICTED : evictNonVisible(store.thumbs, store.visible, MAX_THUMB_CACHE);
}

export function markThumbFailed(store: ThumbStore, id: string): readonly string[] {
  store.failed.delete(id);
  store.failed.add(id);
  return store.failed.size <= MAX_THUMB_CACHE ? EMPTY_EVICTED : evictNonVisible(store.failed, store.visible, MAX_THUMB_CACHE);
}

export function pruneThumbCache(store: ThumbStore): readonly string[] {
  let evicted: string[] | undefined;
  const push = (id: string) => {
    if (!evicted) evicted = [];
    evicted.push(id);
  };
  for (const id of store.thumbs.keys()) {
    if (!store.photoIds.has(id)) { store.thumbs.delete(id); push(id); }
  }
  for (const id of store.failed) {
    if (!store.photoIds.has(id)) { store.failed.delete(id); push(id); }
  }
  if (store.thumbs.size > MAX_THUMB_CACHE) evicted = evictNonVisible(store.thumbs, store.visible, MAX_THUMB_CACHE, evicted);
  if (store.failed.size > MAX_THUMB_CACHE) evicted = evictNonVisible(store.failed, store.visible, MAX_THUMB_CACHE, evicted);
  for (const id of store.thumbToken.keys()) {
    if (!store.visible.has(id) && !store.inflight.has(id)) store.thumbToken.delete(id);
  }
  return evicted ?? EMPTY_EVICTED;
}

export function reconcileThumbsOnList(store: ThumbStore): void {
  for (const id of store.thumbs.keys()) {
    if (!store.photoIds.has(id)) store.thumbs.delete(id);
  }
  for (const id of store.failed) {
    if (!store.photoIds.has(id)) store.failed.delete(id);
  }
  store.inflight.clear();
  store.thumbToken.clear();
  store.thumbSerial += 1;
}

export function nextThumbId(store: ThumbStore): string | null {
  for (const id of store.visible) {
    if (store.thumbs.has(id) || store.failed.has(id) || store.inflight.has(id)) continue;
    return id;
  }
  return null;
}

export function subscribeThumbListener(store: ThumbStore, id: string, listener: () => void): () => void {
  let listeners = store.thumbListeners.get(id);
  if (!listeners) {
    listeners = new Set();
    store.thumbListeners.set(id, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = store.thumbListeners.get(id);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) store.thumbListeners.delete(id);
  };
}

export function queueDirtyThumbs(store: ThumbStore, ids: string | readonly string[], extra?: readonly string[]): void {
  if (typeof ids === "string") {
    if (store.thumbListeners.has(ids)) store.dirtyThumbs.add(ids);
  } else {
    for (const id of ids) if (store.thumbListeners.has(id)) store.dirtyThumbs.add(id);
  }
  if (!extra) return;
  for (const id of extra) if (store.thumbListeners.has(id)) store.dirtyThumbs.add(id);
}

export function flushPendingThumbNotify(store: ThumbStore, onLegacyEmit: () => void): void {
  if (store.thumbFlushQueued || (!store.thumbEmitQueued && store.dirtyThumbs.size === 0)) return;
  store.thumbFlushQueued = true;
  queueMicrotask(() => {
    if (!store.thumbFlushQueued) return;
    store.thumbFlushQueued = false;
    const emitLegacy = store.thumbEmitQueued;
    store.thumbEmitQueued = false;
    const dirty = store.dirtyThumbs;
    if (dirty.size > 0) {
      store.dirtyThumbs = new Set();
      for (const id of dirty) {
        const listeners = store.thumbListeners.get(id);
        if (!listeners) continue;
        for (const listener of [...listeners]) listener();
      }
    }
    if (emitLegacy) onLegacyEmit();
  });
}
