import type { DetectionResult } from "../../../lib/retouch/detectTypes";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import type { SkinPack } from "../../../lib/retouch/skinPack";
import type { HslBand } from "../../../lib/retouch/gradeRecipe";

/** What the preview needs from the renderer; RetouchRenderer satisfies it, and a test hands in a counting stand-in. */
export interface PreviewTarget {
  setRecipe(recipe: RetouchRecipe): void;
  setWarp(recipe: RetouchRecipe, result: DetectionResult | null): void;
  setSkin(skin: RetouchRecipe["skin"], pack: SkinPack | null): void;
  setClip(mode: number): void;
  setRange(band: HslBand | null): void;
  drawPreview(width: number, height: number): void;
  /** Reading these can build the warp map: see RetouchRenderer.outputHeight. */
  readonly outputHeight: number;
  readonly sourceHeight: number;
}

export interface PreviewInput {
  recipe: RetouchRecipe;
  detection: DetectionResult | null;
  skinPack: SkinPack | null;
  clip: number;
  gradeRange: HslBand | null;
}

export interface PreviewFrameEnv {
  requestFrame(callback: () => void): number;
  cancelFrame(handle: number): void;
  /** Called inside the frame, after the last input of that frame, with the output height over the source height. */
  setOutputScale(scale: number): void;
  /** The size to draw at; it may read the target's size, so it runs inside the frame too. */
  bufferSize(target: PreviewTarget): { width: number; height: number };
}

/**
 * Hands the inputs to the renderer and draws once in the next frame. Nothing that reads the warp (outputHeight) runs before the
 * frame: setWarp only marks the map stale, and the first read builds it, so a read per commit would build one map per commit.
 * Reading inside the frame folds any number of commits made before it into one build. The returned function cancels the frame,
 * and the next commit schedules its own.
 */
export function schedulePreviewDraw(target: PreviewTarget, input: PreviewInput, env: PreviewFrameEnv): () => void {
  target.setRecipe(input.recipe);
  target.setWarp(input.recipe, input.detection);
  target.setSkin(input.recipe.skin, input.skinPack);
  target.setClip(input.clip);
  target.setRange(input.gradeRange);
  const handle = env.requestFrame(() => {
    env.setOutputScale(target.outputHeight / target.sourceHeight);
    const { width, height } = env.bufferSize(target);
    target.drawPreview(width, height);
  });
  return () => env.cancelFrame(handle);
}
