import { bodyDisplacement, type BodyAdjustment } from "./bodyWarp";
import { applyBodyWidth, bodyWidthActive } from "./bodyWidth";
import { applyBrushStrokes, type BrushStroke } from "./brushWarp";
import type { DetectionResult } from "./detectTypes";
import { applyFaceWarp, type FaceAdjustment } from "./faceWarp";
import { FACE_KEYS, type OtherFaces } from "./faceKeys";
import { applyTorsoLength, bodyShiftActive } from "./torsoLength";
import { applyBodyBlobs, bodyBlobsActive } from "./bodyBlobs";
import { applyBodyHeadSize, bodyHeadSizeActive } from "./bodyHeadSize";
import { applyWaistContour } from "./waistContour";
import type { RetouchRecipe } from "./recipe";

/** The displacement texture, plus how much the fold guard had to ease each face edit. */
export interface ComposedWarp extends ReturnType<typeof bodyDisplacement> {
  /**
   * Face index -> gain kept by the fold guard (face/foldGuard.ts), only for faces where it eased the edit: a value
   * below 1 is the fraction of that face's edit that was drawn, 0 means none of it. An empty object means no easing.
   */
  faceRelax?: Record<number, number>;
}

const shapeActive = (face: FaceAdjustment): boolean =>
  FACE_KEYS.some((key) => key !== "faceHighlight" && (face.values[key] !== 0 || (face.right[key] ?? 0) !== 0));

/**
 * The selected face plus every face of `otherFaces`, lowest index first, so the map does not depend on which face is the
 * selected one. A stale otherFaces entry for the selected index is ignored: `face` owns that index.
 */
export function warpFaces(face: FaceAdjustment, otherFaces?: OtherFaces): FaceAdjustment[] {
  const faces = [face];
  for (const [name, other] of Object.entries(otherFaces ?? {})) {
    const index = Number(name);
    if (Number.isInteger(index) && index >= 0 && index !== face.selected) faces.push({ ...other, selected: index });
  }
  return faces.sort((a, b) => a.selected - b.selected);
}

/**
 * One backward displacement texture for body, face, and later manual strokes. `face` is the selected face
 * (recipe.face) and `otherFaces` the rest (recipe.otherFaces); every face with a value is warped.
 */
export function composeWarp(
  body: BodyAdjustment, face: FaceAdjustment, result: DetectionResult | null, strokes: readonly BrushStroke[] = [], otherFaces?: OtherFaces,
): ComposedWarp | null {
  const faces = warpFaces(face, otherFaces);
  if (!bodyShiftActive(body) && !bodyBlobsActive(body) && !bodyHeadSizeActive(body) && body.legs === 0 && !bodyWidthActive(body) && !faces.some(shapeActive) && !strokes.length) return null;
  const map: ComposedWarp = bodyDisplacement(body);
  applyTorsoLength(map, body, result);
  applyBodyBlobs(map, body, result);
  applyBodyHeadSize(map, body, result, body.headSizeFace ?? face.selected);
  const faceRelax: Record<number, number> = {};
  for (const adjustment of faces) {
    // A face with only tone values (faceHighlight) draws nothing into the map; skipping it saves a full-map copy and the fold check.
    if (!shapeActive(adjustment)) continue;
    const gain = applyFaceWarp(map.data, map.width, map.height, adjustment, result);
    if (gain < 1) faceRelax[adjustment.selected] = gain;
  }
  map.faceRelax = faceRelax;
  applyBodyWidth(map, body, result);
  applyWaistContour(map, body.waistContourLeft ?? 0, body.waistContourRight ?? 0, result, body.waistContourVersion);
  applyBrushStrokes(map, strokes);
  return map;
}

/** composeWarp for a whole recipe: the preview, the baked result and the landmark overlay should all call this. */
export function composeRecipeWarp(recipe: RetouchRecipe, result: DetectionResult | null): ComposedWarp | null {
  return composeWarp(recipe.body, recipe.face, result, recipe.brush, recipe.otherFaces);
}
