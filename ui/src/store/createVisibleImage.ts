import type { GenerateItem } from "../types";
import type { AppState } from "./storeTypes";

type CreateVisibleState = Pick<AppState, "currentImage" | "createResultFilename">;

/** The history's own identity for a result (`historyKey` in storeHelpers, repeated here so pure selectors stay free of the store's imports). */
const resultKey = (item: Pick<GenerateItem, "filename" | "image">): string => item.filename ?? item.image;

/**
 * The create screen draws only a result the user picked or made in this session. `currentImage` keeps whatever the app restored
 * at launch for the canvas and the library; this selector hides it unless it is the one the session marked. A result is
 * identified the way the history identifies it (`resultKey`: its file, or its image when it has no file), so a result
 * the user just made is never hidden for lacking a filename.
 */
export function selectCreateVisibleImage(state: CreateVisibleState): GenerateItem | null {
  const image = state.currentImage;
  return image && resultKey(image) === state.createResultFilename ? image : null;
}

/** Marks `item` as the result the create screen shows: written wherever the user picks or makes a result. */
export function markCreateResult(item: GenerateItem | null): { createResultFilename: string | null } {
  return { createResultFilename: item ? resultKey(item) : null };
}

/**
 * Where the app swaps `currentImage` for a neighbour (trash, delete) the mark moves along only if the old image was on show;
 * a hidden image never makes its replacement appear.
 */
export function followCreateResult(
  state: CreateVisibleState,
  next: GenerateItem | null,
): { createResultFilename: string | null } | Record<string, never> {
  if (next === state.currentImage) return {};
  return { createResultFilename: selectCreateVisibleImage(state) && next ? resultKey(next) : null };
}

/** Asset generation names its flights with this prefix so the poll path can tell their results are not the create screen's. */
export const ASSET_GEN_FLIGHT_PREFIX = "ag_";
