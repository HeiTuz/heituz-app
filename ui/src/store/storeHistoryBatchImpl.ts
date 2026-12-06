import { t } from "../i18n";
import type { GenerateItem } from "../types";
import { TRASH_UNDO_MS, trashHistoryItemImpl } from "./storeHistoryImpl";
import type { StoreGet, StoreSet, TrashPendingEntry } from "./storeTypes";

/**
 * Moves several results to the app trash through the one-item path (so each keeps its own bookkeeping), then offers a single
 * Undo that brings all of them back. An item that fails has already said so; the others still go.
 */
export async function trashHistoryItemsImpl(items: readonly GenerateItem[], set: StoreSet, get: StoreGet): Promise<void> {
  const sink: TrashPendingEntry[] = [];
  for (const item of items) await trashHistoryItemImpl(item, set, get, sink);
  const undoable = sink.filter((entry) => entry.trashId !== "");
  if (undoable.length > 0) set({ trashPending: { ...undoable[0]!, batch: undoable, expiresAt: Date.now() + TRASH_UNDO_MS } });
  if (sink.length > undoable.length) get().showToast(t("gallery.deletedMany", { count: sink.length }));
}
