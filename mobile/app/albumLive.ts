import { albumCopy } from "./albumState";
import {
  albumFixtureKey, albumUsesFixture, limitedFailureMessage, openFailureMessage,
  parseNativeAccess, parsePhotoIndex, sameIdList,
  type AlbumBridge, type LivePhoto, type NativeAccess, type OpenOutcome,
} from "./albumLiveFormat";
import {
  MAX_THUMB_CONCURRENCY, flushPendingThumbNotify, markThumbFailed, nextThumbId, pruneThumbCache,
  queueDirtyThumbs, reconcileThumbsOnList, setCachedThumb, subscribeThumbListener, touchThumb, type ThumbStore,
} from "./albumThumbCache";

export { albumFixtureKey, albumUsesFixture, parseNativeAccess, parsePhotoIndex };
export type { AlbumBridge, LivePhoto, NativeAccess };

export type LiveView = {
  access: "disconnected" | "full" | "limited" | "denied";
  photos: readonly LivePhoto[];
  thumbs: ReadonlyMap<string, string>;
  failedThumbs: readonly string[];
  failedThumbSet: ReadonlySet<string>;
  loading: boolean;
  error: string | null;
  openError: string | null;
  openErrorId: string | null;
  queryFailed: boolean;
  booting: boolean;
};

type Box = ThumbStore & {
  bridge: AlbumBridge;
  discard: (path: string) => void;
  generation: number;
  openEpoch: number;
  appliedRevision: number;
  queried: boolean;
  booting: boolean;
  queryFailed: boolean;
  access: NativeAccess;
  photos: LivePhoto[];
  loading: boolean;
  error: string | null;
  openError: string | null;
  openErrorId: string | null;
  scopes: Map<string, ReadonlySet<string>>;
  thumbRetried: Set<string>;
  requestInFlight: number;
  listeners: Set<(view: LiveView) => void>;
  structuralListeners: Set<(view: LiveView) => void>;
};

function granted(value: NativeAccess): value is "full" | "limited" {
  return value === "full" || value === "limited";
}

function blankBox(bridge: AlbumBridge, discard: (path: string) => void): Box {
  return {
    bridge, discard, generation: 0, openEpoch: 0, appliedRevision: bridge.getRevision(),
    queried: false, booting: true, queryFailed: false, access: "undetermined", photos: [],
    thumbs: new Map(), failed: new Set(), loading: false, error: null, openError: null, openErrorId: null, scopes: new Map(),
    visible: new Set(), photoIds: new Set(), inflight: new Set(), thumbToken: new Map(), thumbSerial: 0,
    thumbListeners: new Map(), dirtyThumbs: new Set(), thumbFlushQueued: false, thumbRetried: new Set(),
    requestInFlight: 0, thumbEmitQueued: false, listeners: new Set(), structuralListeners: new Set(),
  };
}

function liveView(box: Box): LiveView {
  const shown = !box.queried || box.access === "undetermined" ? "disconnected" : box.access;
  const open = shown === "full" || shown === "limited";
  return {
    access: shown, photos: open ? box.photos : [], thumbs: new Map(box.thumbs),
    failedThumbs: [...box.failed], failedThumbSet: new Set(box.failed),
    loading: open && box.loading, error: open ? box.error : null, openError: open ? box.openError : null,
    openErrorId: open ? box.openErrorId : null, queryFailed: box.queryFailed, booting: box.booting,
  };
}

function emitLegacy(box: Box) {
  if (box.listeners.size === 0) return;
  const next = liveView(box);
  for (const listener of [...box.listeners]) listener(next);
}

function emit(box: Box) {
  box.thumbEmitQueued = false;
  if (box.listeners.size > 0 || box.structuralListeners.size > 0) {
    const next = liveView(box);
    for (const listener of [...box.listeners]) listener(next);
    for (const listener of [...box.structuralListeners]) listener(next);
  }
  flushPendingThumbNotify(box, () => emitLegacy(box));
}

function scheduleThumbEmit(box: Box, ids: string | readonly string[], extra?: readonly string[]) {
  queueDirtyThumbs(box, ids, extra);
  if (box.listeners.size > 0) box.thumbEmitQueued = true;
  flushPendingThumbNotify(box, () => emitLegacy(box));
}

function dropCache(box: Box) {
  box.photos = [];
  box.photoIds = new Set();
  invalidateThumbs(box);
}

function invalidateThumbs(box: Box) {
  box.thumbs = new Map();
  box.failed = new Set();
  box.inflight = new Set();
  box.thumbToken = new Map();
  box.thumbSerial += 1;
}

function revisionOf(box: Box) {
  return box.bridge.getRevision();
}

function refreshVisible(box: Box): readonly string[] {
  const visible = new Set<string>();
  for (const ids of box.scopes.values()) {
    for (const id of ids) {
      if (!box.photoIds.has(id)) continue;
      visible.add(id);
      touchThumb(box, id);
    }
  }
  box.visible = visible;
  return pruneThumbCache(box);
}

function syncVisible(box: Box) {
  const evicted = refreshVisible(box);
  if (evicted.length > 0) scheduleThumbEmit(box, evicted);
}

function pruneScopes(box: Box) {
  for (const [scope, current] of box.scopes) {
    const next = new Set<string>();
    for (const id of current) if (box.photoIds.has(id)) next.add(id);
    if (next.size !== current.size) box.scopes.set(scope, next);
  }
  const evicted = refreshVisible(box);
  if (evicted.length > 0) queueDirtyThumbs(box, evicted);
}

function stale(box: Box, gen: number, revision: number) {
  return gen !== box.generation || revisionOf(box) !== revision || !granted(box.access);
}

async function oneThumb(box: Box, id: string, gen: number, revision: number) {
  const token = ++box.thumbSerial;
  box.thumbToken.set(id, token);
  box.inflight.add(id);
  try {
    const uri = await box.bridge.thumbnail(id);
    if (box.thumbToken.get(id) !== token) return;
    box.inflight.delete(id);
    if (stale(box, gen, revision) || !box.visible.has(id)) {
      box.thumbToken.delete(id);
      return;
    }
    if (!uri) {
      scheduleThumbEmit(box, id, markThumbFailed(box, id));
      return;
    }
    box.failed.delete(id);
    box.thumbRetried.delete(id);
    scheduleThumbEmit(box, id, setCachedThumb(box, id, uri));
  } catch {
    if (box.thumbToken.get(id) !== token) return;
    box.inflight.delete(id);
    if (stale(box, gen, revision) || !box.visible.has(id)) {
      box.thumbToken.delete(id);
      return;
    }
    box.thumbs.delete(id);
    scheduleThumbEmit(box, id, markThumbFailed(box, id));
  }
}

async function runThumbWorker(box: Box, gen: number, revision: number) {
  while (!stale(box, gen, revision)) {
    const id = nextThumbId(box);
    if (!id) return;
    await oneThumb(box, id, gen, revision);
  }
}

function pumpThumbs(box: Box, gen: number, revision: number) {
  if (stale(box, gen, revision)) return;
  const slots = MAX_THUMB_CONCURRENCY - box.inflight.size;
  if (slots <= 0) return;
  const workers: Array<Promise<void>> = [];
  for (let i = 0; i < slots; i += 1) {
    const id = nextThumbId(box);
    if (!id) break;
    const first = oneThumb(box, id, gen, revision);
    workers.push(first.then(() => runThumbWorker(box, gen, revision)));
  }
  if (workers.length > 0) return Promise.all(workers);
}

function acceptList(box: Box, parsed: { ok: true; photos: LivePhoto[] } | { ok: false }, gen: number, revision: number) {
  box.loading = false;
  if (!parsed.ok) {
    box.photos = [];
    box.photoIds = new Set();
    invalidateThumbs(box);
    box.appliedRevision = revision;
    box.error = albumCopy.failed;
    emit(box);
    return;
  }
  box.photos = parsed.photos;
  box.photoIds = new Set(parsed.photos.map((photo) => photo.id));
  reconcileThumbsOnList(box);
  box.appliedRevision = revision;
  box.error = null;
  box.openError = null;
  box.openErrorId = null;
  pruneScopes(box);
  emit(box);
  return pumpThumbs(box, gen, revision);
}

async function loadList(box: Box, gen: number, revision: number): Promise<unknown> {
  if (gen !== box.generation || !granted(box.access)) return;
  box.loading = true;
  box.error = null;
  box.queryFailed = false;
  emit(box);
  let text: string;
  try {
    text = await box.bridge.listPhotos();
  } catch {
    if (gen !== box.generation || !granted(box.access)) return;
    const latest = revisionOf(box);
    if (latest !== revision) return loadList(box, gen, latest);
    box.loading = false;
    box.appliedRevision = revision;
    box.error = albumCopy.failed;
    emit(box);
    return;
  }
  if (gen !== box.generation || !granted(box.access)) return;
  const latest = revisionOf(box);
  if (latest !== revision) return loadList(box, gen, latest);
  return acceptList(box, parsePhotoIndex(text), gen, revision);
}

function closeAccess(box: Box, next: NativeAccess) {
  box.access = next;
  box.queried = true;
  box.queryFailed = false;
  box.booting = false;
  dropCache(box);
  box.openEpoch += 1;
  box.loading = false;
  box.error = null;
  box.openError = null;
  box.openErrorId = null;
  box.appliedRevision = revisionOf(box);
  emit(box);
}

async function applyAccess(box: Box, next: NativeAccess | null, gen: number, revision: number) {
  if (gen !== box.generation) return;
  box.booting = false;
  if (!next) {
    box.queried = true;
    box.queryFailed = true;
    dropCache(box);
    box.openEpoch += 1;
    box.loading = false;
    box.appliedRevision = revisionOf(box);
    emit(box);
    return;
  }
  const changed = box.queried && next !== box.access;
  if (!granted(next)) return closeAccess(box, next);
  box.access = next;
  box.queried = true;
  box.queryFailed = false;
  if (changed) {
    dropCache(box);
    box.openEpoch += 1;
  } else if (revisionOf(box) !== revision) {
    box.openEpoch += 1;
  }
  await loadList(box, gen, revisionOf(box));
}

async function readAccess(box: Box, gen: number) {
  let raw: string;
  try {
    raw = await box.bridge.getAccess();
  } catch {
    if (gen !== box.generation) return;
    box.booting = false;
    box.loading = false;
    box.queried = true;
    box.queryFailed = true;
    box.appliedRevision = revisionOf(box);
    emit(box);
    return;
  }
  await applyAccess(box, parseNativeAccess(raw), gen, revisionOf(box));
}

function bump(box: Box) {
  box.generation += 1;
  return box.generation;
}

async function requestAccess(box: Box) {
  box.requestInFlight += 1;
  const gen = bump(box);
  box.openEpoch += 1;
  let raw: string;
  try {
    raw = await box.bridge.requestAccess();
  } catch {
    box.requestInFlight -= 1;
    if (gen !== box.generation) return;
    box.booting = false;
    box.loading = false;
    box.queried = true;
    box.queryFailed = true;
    emit(box);
    return;
  }
  box.requestInFlight -= 1;
  await applyAccess(box, parseNativeAccess(raw), gen, revisionOf(box));
}

function retryRead(box: Box) {
  return readAccess(box, bump(box));
}

async function noteActive(box: Box) {
  if (box.requestInFlight > 0) return;
  const gen = box.generation;
  let raw: string;
  try {
    raw = await box.bridge.getAccess();
  } catch {
    return;
  }
  if (gen !== box.generation || box.requestInFlight > 0) return;
  const next = parseNativeAccess(raw);
  // 앱이 중단된 동안 허용 사진만 바뀌면 권한 이름은 여전히 limited다.
  if (next === box.access && !granted(box.access) && box.queried && !box.queryFailed) return;
  if (next === box.access && box.access === "full" && revisionOf(box) === box.appliedRevision && box.queried && !box.queryFailed) return;
  box.openEpoch += 1;
  await applyAccess(box, next, bump(box), revisionOf(box));
}

function pollRevision(box: Box) {
  if (!box.queried || box.booting) return;
  if (revisionOf(box) === box.appliedRevision) return;
  box.openEpoch += 1;
  return readAccess(box, bump(box));
}

async function manageLimited(box: Box) {
  try {
    await box.bridge.manageLimited();
  } catch (error) {
    box.loading = false;
    box.error = limitedFailureMessage(error);
    emit(box);
    return;
  }
  const gen = bump(box);
  box.openEpoch += 1;
  let raw: string;
  try {
    raw = await box.bridge.getAccess();
  } catch {
    if (gen !== box.generation) return;
    box.booting = false;
    box.loading = false;
    box.queryFailed = true;
    emit(box);
    return;
  }
  await applyAccess(box, parseNativeAccess(raw), gen, revisionOf(box));
}

function retainVisible(box: Box, scope: string, ids: readonly string[]) {
  const existing = box.scopes.get(scope);
  if (existing ? sameIdList(existing, ids) : ids.length === 0) return;
  box.scopes.set(scope, new Set(ids));
  syncVisible(box);
  void pumpThumbs(box, box.generation, revisionOf(box));
}

function failThumb(box: Box, id: string) {
  if (!box.photoIds.has(id)) return;
  const cached = box.thumbs.get(id);
  if (cached?.startsWith("file://") && !box.thumbRetried.has(id)) {
    box.thumbRetried.add(id);
    box.thumbs.delete(id);
    scheduleThumbEmit(box, id);
    void pumpThumbs(box, box.generation, revisionOf(box));
    return;
  }
  const evicted = markThumbFailed(box, id);
  box.thumbs.delete(id);
  box.inflight.delete(id);
  box.thumbToken.delete(id);
  box.thumbSerial += 1;
  scheduleThumbEmit(box, id, evicted);
}

function retryThumb(box: Box, id: string) {
  box.failed.delete(id);
  box.thumbs.delete(id);
  scheduleThumbEmit(box, id);
  void pumpThumbs(box, box.generation, revisionOf(box));
}

function abandoned(box: Box, id: string, gen: number, epoch: number, revision: number) {
  return gen !== box.generation || epoch !== box.openEpoch || revisionOf(box) !== revision || !granted(box.access)
    || !box.photoIds.has(id);
}

function quietOpen(box: Box) {
  if (box.openError == null && box.openErrorId == null) return;
  box.openError = null;
  box.openErrorId = null;
  emit(box);
}

function failOpen(box: Box, id: string, message: string) {
  box.openError = message;
  box.openErrorId = id;
  emit(box);
}

async function openAsset(box: Box, id: string): Promise<OpenOutcome> {
  if (!granted(box.access) || !box.photoIds.has(id)) return null;
  quietOpen(box);
  const gen = box.generation;
  const epoch = ++box.openEpoch;
  const revision = revisionOf(box);
  let path: string;
  try {
    path = await box.bridge.openAsset(id);
  } catch (error) {
    if (abandoned(box, id, gen, epoch, revision)) return null;
    const message = openFailureMessage(error);
    failOpen(box, id, message);
    return { ok: false, message };
  }
  if (!path) return null;
  if (abandoned(box, id, gen, epoch, revision)) {
    box.discard(path);
    return null;
  }
  return { ok: true, path };
}

export function createLiveAlbum(bridge: AlbumBridge, discard: (path: string) => void) {
  const box = blankBox(bridge, discard);
  return {
    subscribe(listener: (view: LiveView) => void) {
      box.listeners.add(listener);
      listener(liveView(box));
      return () => { box.listeners.delete(listener); };
    },
    subscribeStructural(listener: (view: LiveView) => void) {
      box.structuralListeners.add(listener);
      listener(liveView(box));
      return () => { box.structuralListeners.delete(listener); };
    },
    subscribeThumb(id: string, listener: () => void) { return subscribeThumbListener(box, id, listener); },
    thumbUri(id: string) { return box.thumbs.get(id) ?? ""; },
    isThumbFailed(id: string) { return box.failed.has(id); },
    thumbCount() { return box.thumbs.size; },
    failedThumbs() { return [...box.failed]; },
    failedThumbCount() { return box.failed.size; },
    start() { return readAccess(box, bump(box)); },
    request() { return requestAccess(box); },
    retry() { return retryRead(box); },
    noteActive() { return noteActive(box); },
    poll() { return pollRevision(box); },
    manageLimited() { return manageLimited(box); },
    retainVisible(scope: string, ids: readonly string[]) { retainVisible(box, scope, ids); },
    failThumb(id: string) { failThumb(box, id); },
    retryThumb(id: string) { retryThumb(box, id); },
    open(id: string) { return openAsset(box, id); },
    release(path: string) { box.discard(path); },
    cancelOpen() {
      box.openEpoch += 1;
      quietOpen(box);
    },
  };
}
