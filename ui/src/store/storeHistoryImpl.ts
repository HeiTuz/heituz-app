import type { GenerateItem, MultimodeSequenceStatus } from "../types";
import {
  getHistory,
  deleteHistoryItem,
  permanentlyDeleteHistoryItem,
  importLocalImage,
} from "../lib/api";
import { restoreTrashItem } from "../lib/api-trash";
import { consumePermanentDeleteGrant } from "../lib/permanentDeleteConfirm";
import type { GalleryShortcutAction } from "../lib/galleryShortcuts";
import {
  getNeighborAfterRemoval,
  getShortcutTarget,
  getVisibleGalleryItems,
  resolveVisibleShortcutCurrent,
} from "../lib/galleryShortcuts";
import { getGalleryItemKey } from "../lib/galleryNavigation";
import { compareSequenceItems, getSidebarHistoryShortcutTarget } from "../lib/history/sidebarHistory";
import { resolveWorkspaceSettings } from "../lib/workspaceProfile";
import { releaseOrphanedPreview } from "../lib/multimodeSequences";
import { historyRemoval } from "../lib/historyRemoval";
import { t } from "../i18n";
import { followCreateResult, markCreateResult } from "./createVisibleImage";
import { useEditSession } from "./storeEditSession";
import {
  getHistoryComposerPatch,
  saveSelectedFilename,
  loadSelectedFilename,
} from "./storePersistence";
import {
  HISTORY_LIMIT,
  mapHistoryItem,
  withoutHistoryDuplicate,
  findHistoryDuplicate,
  preserveHistoryMetadata,
  mergeHistoryItems,
  retainHistoryItems,
  removeImageFromMultimodeSequences,
} from "./storeHelpers";
import type { AppState, StoreSet, StoreGet, TrashPendingEntry } from "./storeTypes";

function getActiveSidebarSequenceId(
  state: Pick<AppState, "multimodePreviewFlightId" | "multimodeSequences">,
): string | null {
  const id = state.multimodePreviewFlightId;
  if (!id) return null;
  if (id.startsWith("history:")) return id.slice("history:".length);
  return state.multimodeSequences[id]?.sequenceId ?? null;
}

export async function loadOlderHistoryImpl(set: StoreSet, get: StoreGet): Promise<void> {
  const cursor = get().historyNextCursor;
  if (!cursor || get().historyLoadingOlder) return;
  set({ historyLoadingOlder: true });
  try {
    const res = await getHistory({ limit: HISTORY_LIMIT, cursor });
    const incoming = res.items.map(mapHistoryItem);
    set((s) => {
      const seen = new Set(s.history.map((item) => item.filename ?? item.image));
      const appended = incoming.filter((item) => {
        const key = item.filename ?? item.image;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return {
        history: [...s.history, ...appended],
        historyNextCursor: res.nextCursor,
        historyLoadingOlder: false,
        loadedHistoryRetainLimit: Math.max(
          s.loadedHistoryRetainLimit,
          s.history.length + appended.length,
        ),
      };
    });
  } catch {
    set({ historyLoadingOlder: false });
    get().showToast(t("gallery.loadOlderFailed"), true);
  }
}

export async function loadFavoriteHistoryImpl(set: StoreSet, get: StoreGet): Promise<void> {
  try {
    const res = await getHistory({ limit: HISTORY_LIMIT, favoritesOnly: true });
    const incoming = res.items.map(mapHistoryItem);
    set((s) => {
      const history = mergeHistoryItems(s.history, incoming);
      return {
        history,
        favoriteHistoryNextCursor: res.nextCursor,
        loadedHistoryRetainLimit: Math.max(s.loadedHistoryRetainLimit, history.length),
        galleryFavorites: new Set([
          ...Array.from(s.galleryFavorites),
          ...incoming.filter((item) => item.filename).map((item) => item.filename!),
        ]),
      };
    });
  } catch {
    get().showToast(t("gallery.loadOlderFailed"), true);
  }
}

export async function loadOlderFavoriteHistoryImpl(set: StoreSet, get: StoreGet): Promise<void> {
  const cursor = get().favoriteHistoryNextCursor;
  if (!cursor || get().favoriteHistoryLoadingOlder) return;
  set({ favoriteHistoryLoadingOlder: true });
  try {
    const res = await getHistory({ limit: HISTORY_LIMIT, cursor, favoritesOnly: true });
    const incoming = res.items.map(mapHistoryItem);
    set((s) => {
      const history = mergeHistoryItems(s.history, incoming);
      return {
        history,
        favoriteHistoryNextCursor: res.nextCursor,
        favoriteHistoryLoadingOlder: false,
        loadedHistoryRetainLimit: Math.max(s.loadedHistoryRetainLimit, history.length),
        galleryFavorites: new Set([
          ...Array.from(s.galleryFavorites),
          ...incoming.filter((item) => item.filename).map((item) => item.filename!),
        ]),
      };
    });
  } catch {
    set({ favoriteHistoryLoadingOlder: false });
    get().showToast(t("gallery.loadOlderFailed"), true);
  }
}

export function selectHistoryImpl(item: GenerateItem, set: StoreSet, get: StoreGet): void {
  const selectedAt = Date.now();
  const history = get().history;
  const target = item.canvasVersion
    ? resolveVisibleShortcutCurrent(history, item) ?? getVisibleGalleryItems(history)[0] ?? null
    : resolveVisibleShortcutCurrent(history, item) ?? item;
  saveSelectedFilename(target?.filename ?? null);
  if (target) useEditSession.getState().retarget(target); // a canvas session follows the pick; a photo session keeps its photo
  const shouldRestoreComposer = resolveWorkspaceSettings(get().workspaceProfile).restoreComposerFromHistory;
  const isComposerDirty = get().prompt.trim() !== "" || get().insertedPrompts.length > 0;
  const composerPatch =
    shouldRestoreComposer && target && !isComposerDirty
      ? getHistoryComposerPatch(target)
      : {};
  const previewId = get().multimodePreviewFlightId;
  const activeSeq = previewId ? get().multimodeSequences[previewId] : null;
  const isWithinGrid = activeSeq && target && activeSeq.images.some(
    (img) => img.filename === target.filename,
  );
  set((state) => ({
    currentImage: target,
    ...markCreateResult(target),
    lastHistorySelectedAt: selectedAt,
    unseenGeneratedCount: 0,
    multimodePreviewFlightId: isWithinGrid ? previewId : null,
    multimodeSequences: releaseOrphanedPreview(state.multimodeSequences, previewId, Boolean(isWithinGrid)),
    ...composerPatch,
  }));
}

export function showHistorySequenceImpl(sequenceId: string, set: StoreSet, get: StoreGet): void {
  const selectedAt = Date.now();
  const items = get().history
    .filter((item) => item.sequenceId === sequenceId && !item.canvasVersion)
    .sort(compareSequenceItems);
  if (items.length === 0) return;
  const previewId = `history:${sequenceId}`;
  const requested = Math.max(
    items.length,
    ...items.map((item) => item.sequenceTotalRequested ?? 0),
  );
  const returned = items.length;
  const status: MultimodeSequenceStatus =
    items[0]?.sequenceStatus === "empty"
      ? "empty"
      : returned >= requested
        ? "complete"
        : "partial";
  saveSelectedFilename(null);
  // The session ends first, in the same synchronous call, so no frame shows a sequence with a canvas open.
  useEditSession.getState().close("done");
  set((state) => ({
    currentImage: null,
    createResultFilename: null,
    lastHistorySelectedAt: selectedAt,
    unseenGeneratedCount: 0,
    multimodePreviewFlightId: previewId,
    multimodeSequences: {
      ...releaseOrphanedPreview(state.multimodeSequences, state.multimodePreviewFlightId, false),
      [previewId]: {
        sequenceId,
        requestId: previewId,
        requested,
        returned,
        images: items,
        partials: [],
        status,
      },
    },
  }));
}

export function selectHistoryShortcutTargetImpl(
  action: GalleryShortcutAction,
  _set: StoreSet,
  get: StoreGet,
): void {
  const state = get();
  const workspaceSettings = resolveWorkspaceSettings(state.workspaceProfile);
  if (state.uiMode === "classic" && workspaceSettings.multimodeHistoryGrouping === "sequence") {
    const target = getSidebarHistoryShortcutTarget(
      state.history,
      state.currentImage,
      action,
      getActiveSidebarSequenceId(state),
    );
    if (!target) return;
    if (target.type === "sequence") {
      get().showHistorySequence(target.sequenceId);
      return;
    }
    get().selectHistory(target.item);
    return;
  }
  const target = getShortcutTarget(state.history, state.currentImage, action);
  if (!target) return;
  get().selectHistory(target);
}

/** How long the Undo toast offers to bring a trashed image back. */
export const TRASH_UNDO_MS = 10_000;

/** With `sink` the item is one of a bulk trash: its trash entry is handed to the caller, which shows one Undo for the lot. */
export async function trashHistoryItemImpl(
  item: GenerateItem,
  set: StoreSet,
  get: StoreGet,
  sink?: TrashPendingEntry[],
): Promise<void> {
  const target = item.canvasVersion ? resolveVisibleShortcutCurrent(get().history, item) : item;
  if (!target || target.canvasVersion || !target.filename) {
    get().showToast(t("gallery.deleteFailed"), true);
    return;
  }
  const filename = target.filename;
  try {
    const trashed = await deleteHistoryItem(filename);
    const current = get().currentImage;
    const visibleCurrent = current ? resolveVisibleShortcutCurrent(get().history, current) ?? current : null;
    const removingCurrent = visibleCurrent?.filename === filename;
    const replacement = removingCurrent
      ? getNeighborAfterRemoval(get().history, filename)
      : current;
    const entry = { filename, trashId: trashed.trashId ?? "", item: target };
    const undoable = trashed.trash === "internal" && entry.trashId !== "";
    set((s) => {
      const multimodeSequences = removeImageFromMultimodeSequences(s.multimodeSequences, filename);
      const multimodePreviewFlightId =
        s.multimodePreviewFlightId && !multimodeSequences[s.multimodePreviewFlightId]
          ? null
          : s.multimodePreviewFlightId;
      return {
        history: s.history.filter((h) => h.filename !== filename),
        currentImage: replacement,
        ...followCreateResult(s, replacement),
        multimodePreviewFlightId,
        multimodeSequences,
        trashPending: undoable && !sink ? { ...entry, expiresAt: Date.now() + TRASH_UNDO_MS } : null,
      };
    });
    historyRemoval.announce([filename]);
    if (removingCurrent) saveSelectedFilename(replacement?.filename ?? null);
    sink?.push(entry);
    if (!sink && !undoable) get().showToast(t("gallery.movedToTrash", { filename }));
  } catch (err) {
    console.error("[history] trash failed", err);
    get().showToast(t("gallery.deleteFailed"), true);
  }
}

export async function trashHistorySequenceImpl(
  sequenceId: string,
  set: StoreSet,
  get: StoreGet,
): Promise<void> {
  const items = get().history.filter((item) =>
    item.sequenceId === sequenceId && !item.canvasVersion && Boolean(item.filename),
  );
  const targets = [...new Map(items.map((item) => [item.filename, item])).values()];
  if (targets.length === 0) {
    get().showToast(t("gallery.deleteFailed"), true);
    return;
  }
  const ok = window.confirm(t("history.deleteSequenceConfirm", { count: targets.length }));
  if (!ok) return;
  const sink: TrashPendingEntry[] = [];
  for (const item of targets) await trashHistoryItemImpl(item, set, get, sink);
  const undoable = sink.filter((entry) => entry.trashId !== "");
  const first = undoable[0];
  if (first) {
    set({ trashPending: { ...first, batch: undoable, expiresAt: Date.now() + TRASH_UNDO_MS } });
  }
  const failed = targets.length - sink.length;
  if (failed > 0) {
    get().showToast(t("history.sequenceDeleteFailed", { count: failed }), true);
  } else if (!first) {
    get().showToast(t("history.sequenceDeleted", { count: sink.length }));
  }
}

export async function restorePendingTrashImpl(set: StoreSet, get: StoreGet): Promise<void> {
  const pending = get().trashPending;
  if (!pending) return;
  const entries = pending.batch ?? [pending];
  let restored = 0;
  try {
    // The trash screen's own restore: it also takes the entry out of the trash list, so nothing is left behind there.
    for (const entry of entries) {
      await restoreTrashItem(entry.trashId);
      get().addHistoryItem(entry.item);
      restored += 1;
      historyRemoval.announceRestored();
    }
    set({ trashPending: null });
  } catch (err) {
    console.error("[history] restore failed", err);
    // What came back stays back; Undo keeps offering only the rest.
    if (pending.batch && restored > 0) set({ trashPending: { ...pending, ...entries[restored], batch: entries.slice(restored) } });
    get().showToast(t("gallery.restoreFailed"), true);
  }
}

export async function permanentlyDeleteHistoryItemImpl(
  item: GenerateItem,
  set: StoreSet,
  get: StoreGet,
): Promise<void> {
  const target = item.canvasVersion ? resolveVisibleShortcutCurrent(get().history, item) : item;
  if (!target || target.canvasVersion || !target.filename) {
    get().showToast(t("gallery.deleteFailed"), true);
    return;
  }
  const filename = target.filename;
  // A caller that already asked in the app's own dialog leaves a grant; every other path keeps the browser question.
  const ok = consumePermanentDeleteGrant(filename) || window.confirm(t("result.permanentDeleteConfirm", { filename }));
  if (!ok) return;
  try {
    await permanentlyDeleteHistoryItem(filename);
    const current = get().currentImage;
    const visibleCurrent = current ? resolveVisibleShortcutCurrent(get().history, current) ?? current : null;
    const removingCurrent = visibleCurrent?.filename === filename;
    const replacement = removingCurrent
      ? getNeighborAfterRemoval(get().history, filename)
      : current;
    set((s) => ({
      history: s.history.filter((h) => h.filename !== filename),
      currentImage: replacement,
      ...followCreateResult(s, replacement),
      trashPending:
        s.trashPending?.filename === filename ? null : s.trashPending,
    }));
    historyRemoval.announce([filename]);
    if (removingCurrent) saveSelectedFilename(replacement?.filename ?? null);
    get().showToast(t("gallery.permanentDeleted", { filename }));
  } catch (err) {
    console.error("[history] permanent delete failed", err);
    get().showToast(t("gallery.deleteFailed"), true);
  }
}

export function removeFromHistoryImpl(
  filename: string,
  set: StoreSet,
  get: StoreGet,
): void {
  const s = get();
  const history = s.history.filter((h) => h.filename !== filename);
  const stillCurrent =
    s.currentImage && s.currentImage.filename === filename ? null : s.currentImage;
  set({ history, currentImage: stillCurrent, ...followCreateResult(s, stillCurrent) });
  if (stillCurrent === null) saveSelectedFilename(null);
}

export function addHistoryItemImpl(item: GenerateItem, set: StoreSet, get: StoreGet): void {
  const s = get();
  const withDefaults: GenerateItem = {
    ...item,
    createdAt: item.createdAt || Date.now(),
  };
  const existing = findHistoryDuplicate(s.history, withDefaults);
  const merged = preserveHistoryMetadata(withDefaults, existing);
  const historyWithoutDuplicate = withoutHistoryDuplicate(s.history, merged);
  set({
    history: retainHistoryItems([merged, ...historyWithoutDuplicate], s.loadedHistoryRetainLimit + 1),
    loadedHistoryRetainLimit: Math.max(
      s.loadedHistoryRetainLimit,
      Math.min(s.history.length + 1, s.loadedHistoryRetainLimit + 1),
    ),
  });
}

export async function importLocalImageToHistoryImpl(
  file: File,
  set: StoreSet,
  get: StoreGet,
): Promise<GenerateItem | null> {
  if (!file.type || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
    get().showToast(t("toast.localImportInvalid"), true);
    return null;
  }
  try {
    const item = await importLocalImage(file);
    get().addHistoryItem(item);
    set({ currentImage: item, ...markCreateResult(item), unseenGeneratedCount: 0 });
    if (item.filename) saveSelectedFilename(item.filename);
    get().showToast(t("toast.localImportSuccess"));
    return item;
  } catch {
    get().showToast(t("toast.localImportFailed"), true);
    return null;
  }
}

let hydration: Promise<void> = Promise.resolve();

/** Settles when the history read at launch has been stored (or has failed); anything that merges into the history waits for it. */
export function whenHistoryHydrated(): Promise<void> {
  return hydration;
}

export function hydrateHistoryImpl(set: StoreSet, get: StoreGet): void {
  if (get().historyLoadStatus === "loading") return;
  set({ historyLoadStatus: "loading" });
  hydration = (async () => {
    try {
      const res = await getHistory({ limit: HISTORY_LIMIT });
      const history: GenerateItem[] = res.items.map(mapHistoryItem);
      set({ historyLoadStatus: "idle", historyNextCursor: res.nextCursor, loadedHistoryRetainLimit: HISTORY_LIMIT });
      if (history.length > 0) {
        const selected = loadSelectedFilename();
        const matched = selected
          ? history.find((it) => it.filename === selected)
          : null;
        const visibleHistory = getVisibleGalleryItems(history);
        const currentImage =
          (matched ? resolveVisibleShortcutCurrent(history, matched) : null) ??
          visibleHistory[0] ??
          null;
        set({
          history,
          currentImage,
          // The result restored at launch is not a pick the library should open on.
          libraryStudioSeen: currentImage ? getGalleryItemKey(currentImage) : null,
          historyNextCursor: res.nextCursor,
          loadedHistoryRetainLimit: Math.max(HISTORY_LIMIT, history.length),
        });
        if (currentImage?.filename !== selected) {
          saveSelectedFilename(currentImage?.filename ?? null);
        }
      }
    } catch (err) {
      console.warn("[history] load failed:", err);
      set({ historyLoadStatus: "error" });
    }
  })();
}
