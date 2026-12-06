import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { findCanvasVersionForSource } from "../canvas-mode/canvasModeHelpers";

function photoKey(image: GenerateItem | null): string | null {
  return image?.filename ?? image?.url ?? image?.image ?? null;
}

/** This screen shows the apply state on the panel's own button and in a toast, so the canvas's save-state line has no reader. */
const ignoreSaveState = (): void => {};

export interface PhotoEditSource {
  /** The photo the user chose (held by the screen, not the store's current image). */
  photo: GenerateItem | null;
  /** What the stage shows: the version applied in this visit, else the newest saved version of the photo, else the photo. */
  shown: GenerateItem | null;
  /** True while `shown` is a saved version rather than the photo itself. */
  onVersion: boolean;
  sourceRef: RefObject<GenerateItem | null>;
  mergedRef: RefObject<string | null>;
  setVersion: (item: GenerateItem | null) => void;
  setSaveState: () => void;
}

/**
 * The minimum the canvas keeps for retouching, for the photo edit screen: the original that each apply rebuilds from (so the
 * state before a retouch stays in the version history) and the newest saved version on show (so a second visit continues
 * from the last retouch). The canvas does this inside CanvasModeWorkspace with state it also needs for annotations.
 * The photo comes in as an argument: the screen holds it in state, so a background generation that swaps the store's
 * current image cannot swap the photo being edited.
 */
export function usePhotoEditSource(photo: GenerateItem | null): PhotoEditSource {
  const history = useAppStore((state) => state.history);
  const key = photoKey(photo);
  const sourceRef = useRef<GenerateItem | null>(photo);
  const mergedRef = useRef<string | null>(null);
  const [applied, setApplied] = useState<{ key: string | null; item: GenerateItem } | null>(null);
  // A new photo starts from itself; a version applied to the old one must not carry over.
  useEffect(() => {
    sourceRef.current = photo;
    mergedRef.current = null;
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- only a different photo restarts; edits to the same item do not
  const setVersion = useCallback((item: GenerateItem | null) => setApplied(item ? { key, item } : null), [key]);
  const version = (applied?.key === key ? applied.item : null) ?? findCanvasVersionForSource(history, photo);
  return {
    photo, shown: version ?? photo, onVersion: version !== null, sourceRef, mergedRef, setVersion, setSaveState: ignoreSaveState,
  };
}
