import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { openLibrary } from "../../lib/navigate";
import type { ResultActionHandlers } from "../../lib/resultActions/run";
import { downloadResult } from "../../lib/resultMediaActions";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import type { AgentImageHandle } from "./agentTypes";

/**
 * What the result actions that need this screen's state do for a result made in the conversation (the rest of the dictionary, the photo editor,
 * a variation and the new workflow, runs from `hooks/useResultActions` as it is). Each is what the create screen's result buttons already do,
 * applied to the library's record of the result.
 */

/**
 * Opens the library with this result picked. The library would otherwise move to whatever the create screen shows, when
 * that changed since its last visit; marking that result as seen keeps the pick made here.
 */
export function showItemInLibrary(item: GenerateItem): void {
  const state = useAppStore.getState();
  state.setLibrarySelection("results", getGalleryItemKey(item));
  useAppStore.setState({ libraryStudioSeen: state.currentImage ? getGalleryItemKey(state.currentImage) : null });
  openLibrary("results");
}

/** Moves the result to the trash (the library offers to undo it). True when it is gone from the library. */
export async function trashItem(item: GenerateItem): Promise<boolean> {
  await useAppStore.getState().trashHistoryItem(item);
  return !useAppStore.getState().history.some((entry) => entry.filename === item.filename);
}

/** The handlers this screen gives the dictionary for one result: save to a file, show it in the library, move it to the trash. */
export function resultHandlers(image: AgentImageHandle, onRemoved: ((image: AgentImageHandle) => void) | undefined): ResultActionHandlers {
  return {
    save: (item) => downloadResult(item),
    showInLibrary: (item) => showItemInLibrary(item),
    trash: async (item) => { if (await trashItem(item)) onRemoved?.(image); },
  };
}
