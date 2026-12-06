import { useCallback, useState, type RefObject } from "react";
import { createCanvasVersion } from "../../../lib/api";
import { pixelsToPngBlob } from "../../../lib/retouch/png";
import type { PixelBuffer } from "../../../lib/retouch/renderer";
import type { GenerateItem } from "../../../types";
import { withSourcePrompt } from "../canvasModeHelpers";
import type { RetouchBake } from "../../../../../shared/retouchBake";

export interface RetouchApplyArgs {
  retouchBake: RetouchBake;
  currentImage: GenerateItem | null;
  canvasSourceImageRef: RefObject<GenerateItem | null>;
  lastMergedDataUrlRef: RefObject<string | null>;
  renderFull: () => PixelBuffer;
  setCanvasSaveState: (state: "idle" | "saving" | "saved" | "error") => void;
  setCanvasVersionItem: (item: GenerateItem | null) => void;
  applyMergedCanvasImage: (item: GenerateItem) => void;
  showToast: (message: string, error?: boolean) => void;
  t: (key: string) => string;
  /** Resolves once the screen has painted what was just set. A test hands in its own; the default waits for a real frame. */
  nextFrame?: () => Promise<void>;
}

/**
 * Lets the browser paint before the long render. The "applying" state is committed by now, but the render below holds the page
 * thread for a while: a promise that resolves inside the animation-frame callback would run the render before that paint, so the
 * callback hands on to a timer, which runs after it. A tab in the background never runs frames, so a timer also lets it go.
 */
export function waitForPaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
    setTimeout(resolve, 250);
  });
}

/**
 * Every apply makes a new canvas version of the original image (the route builds it from `sourceFilename`), so the state before
 * this retouch stays in the version history instead of being overwritten.
 */
async function savePng(blob: Blob, source: GenerateItem, retouchBake: RetouchBake): Promise<GenerateItem> {
  const sourceFilename = source.canvasSourceFilename ?? source.filename ?? "";
  const response = await createCanvasVersion({ sourceFilename, image: blob, prompt: source.prompt, retouchBake });
  return withSourcePrompt(response.item, source);
}

/** Renders the recipe once at the original resolution and stores it as a new canvas version. */
export function useRetouchApply(args: RetouchApplyArgs) {
  const {
    currentImage, canvasSourceImageRef, lastMergedDataUrlRef, renderFull, retouchBake,
    setCanvasSaveState, setCanvasVersionItem, applyMergedCanvasImage, showToast, t, nextFrame = waitForPaint,
  } = args;
  const [applying, setApplying] = useState(false);
  // The version this screen saved last, for the card that says what to do with it. It belongs to the photo it was made from.
  const [last, setLast] = useState<{ source: string | null; item: GenerateItem } | null>(null);
  const sourceName = currentImage?.filename ?? null;

  const apply = useCallback(async (): Promise<void> => {
    const source = canvasSourceImageRef.current ?? currentImage;
    if (!source?.filename) {
      showToast(t("canvas.retouch.failed"), true);
      return;
    }
    setApplying(true);
    setLast(null);
    setCanvasSaveState("saving");
    try {
      // The render below blocks the page: show "applying" first.
      await nextFrame();
      // The version is not put into the create form's references: that is the card's "make from this photo", the same on both screens.
      const saved = await savePng(await pixelsToPngBlob(renderFull()), source, retouchBake);
      lastMergedDataUrlRef.current = null;
      setCanvasVersionItem(saved);
      applyMergedCanvasImage(saved);
      setLast({ source: sourceName, item: saved });
      setCanvasSaveState("saved");
      showToast(t("canvas.retouch.applied"));
    } catch (error) {
      // Not "error": that state shows the annotation save's retry button, and this failure has nothing to do with annotations.
      // The recipe stays as it was, so the user can press apply again.
      setCanvasSaveState("idle");
      const renderFailed = error instanceof Error && error.message === "retouch_render_failed";
      showToast(renderFailed ? t("canvas.retouch.renderFailed") : t("canvas.retouch.failed"), true);
    } finally {
      setApplying(false);
    }
  }, [
    applyMergedCanvasImage, canvasSourceImageRef, currentImage, lastMergedDataUrlRef, renderFull, retouchBake, setCanvasSaveState,
    setCanvasVersionItem, showToast, sourceName, t, nextFrame,
  ]);

  return { applying, apply, applied: last && last.source === sourceName ? last.item : null };
}
