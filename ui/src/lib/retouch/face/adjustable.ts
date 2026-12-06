import type { DetectionResult, Landmark } from "../detectTypes";
import { createFaceCtx, type FaceCtx } from "./context";
import { topologyOf } from "./topology";

/**
 * Below this face width (landmark 234 to 454, in pixels of the original image) the sliders look dead. Measured on the
 * real-landmark fixture at +-100, the visible face keys move 0.3 to 9.4 percent of the face width (median about 3.5,
 * faceWidth 3.2), so at 64 px the median key moves about 2 px and the weakest ones a fraction of a pixel. The engine's own
 * gate (face width under 2.5% of the image) is checked too and gives the same answer.
 */
export const SMALL_FACE_MIN_PX = 64;
/**
 * How far the nose tip sits from the middle of the face width ends, in half face widths. 0 is frontal; the 3/4 portraits
 * of the quality audit read 0.56, 0.91 and 1.00 and stay adjustable; past this the head is turned about 50 degrees or more
 * and landmarks 234/454 are no longer the sides of the face. A heuristic from one axis, not measured on real profile photos.
 */
export const PROFILE_NOSE_OFFSET = 1.2;

export type FaceUnadjustableReason = "small" | "profile" | "outOfRange";
export type FaceAdjustable = { ok: true } | { ok: false; reason: FaceUnadjustableReason };

const OK: FaceAdjustable = { ok: true };
const no = (reason: FaceUnadjustableReason): FaceAdjustable => ({ ok: false, reason });

/**
 * Whether the face shape sliders do anything visible on face `index`: outOfRange when there is no such face (or its landmarks
 * are unusable), small when the face is too few pixels wide, profile when the head is turned too far. The engine draws
 * nothing for the first two and little for the third, so the panel should not say "adjustable" for them.
 */
export function faceAdjustable(detection: DetectionResult | null, index: number): FaceAdjustable {
  const points = Number.isInteger(index) && index >= 0 ? detection?.faces?.[index] : undefined;
  if (!detection || !points) return no("outOfRange");
  const topo = topologyOf(detection);
  const left = points[topo.widthEnds[0]], right = points[topo.widthEnds[1]], nose = points[topo.noseTip];
  if (points.length < topo.minPoints || !left || !right || !nose) return no("outOfRange");
  if (![left.x, left.y, right.x, right.y, nose.x, nose.y].every(Number.isFinite)) return no("outOfRange");
  const ctx = createFaceCtx(points, detection, topo);
  if (!ctx || ctx.fw < SMALL_FACE_MIN_PX) return no("small");
  return Math.abs(noseOffset(ctx, left, right, nose)) > PROFILE_NOSE_OFFSET ? no("profile") : OK;
}

/**
 * The nose tip's distance from the middle of the face width ends, in half face widths, measured along the 234 to 454
 * line in pixels. Along that line and not along the image x axis, so a frontal face tilted in the photo (roll) keeps the
 * offset it has upright instead of reading as turned away.
 */
export function noseOffset(ctx: Pick<FaceCtx, "W" | "H" | "fw">, left: Landmark, right: Landmark, nose: Landmark): number {
  const ux = (right.x - left.x) * ctx.W / ctx.fw, uy = (right.y - left.y) * ctx.H / ctx.fw;
  const dx = (nose.x - (left.x + right.x) / 2) * ctx.W, dy = (nose.y - (left.y + right.y) / 2) * ctx.H;
  return (dx * ux + dy * uy) / (ctx.fw / 2);
}

/** faceAdjustable for every detected face, in face order. */
export function facesAdjustable(detection: DetectionResult | null): FaceAdjustable[] {
  return (detection?.faces ?? []).map((_face, index) => faceAdjustable(detection, index));
}

/** Why the face tools cannot work at all on this detection: the code a panel can turn into a message and a next step. */
export type FaceUnavailableReason =
  | "notDetected" // no result yet, or the face detector was not part of it
  | "noFace" // the detector ran and found nobody
  | "noSegmentation" // faces found but no person mask, which the warp weights need
  | "noneAdjustable"; // faces found, but every one is small or turned away

/** null when at least one face can be adjusted. */
export function faceUnavailableReason(detection: DetectionResult | null): FaceUnavailableReason | null {
  if (!detection || !detection.faces) return "notDetected";
  if (detection.faces.length === 0) return "noFace";
  if (!detection.segmentation) return "noSegmentation";
  return facesAdjustable(detection).some((entry) => entry.ok) ? null : "noneAdjustable";
}
