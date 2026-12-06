import type { BodyAdjustment } from "./bodyWarp";
import type { DetectionResult } from "./detectTypes";
import { createFaceCtx } from "./face/context";

/**
 * The body panel's head size (the reference HeadZoom, PoseRefine 406): an
 * isotropic scale about the eye line, +0.047 at +100 and -0.049 at -100 in the reference, that carries
 * the hair top (about 1.5 face widths above the eyes) with it while the neck under the chin stays put. It is a different tool
 * from the face panel's headZoom key, which only moves the cheeks and jaw, so it has its own recipe field.
 */
/** About twice the reference amount (user decision 2026-11-26: the reference 5% reads as too weak on a full-body photo). */
const HEAD_SCALE = 0.1;
/** Face widths from the eye centre: the full scale holds out to FULL, past the hair top, and is gone at ZERO. */
const FULL = 1.6;
const ZERO = 3.4;
/** Face widths below the chin over which the scale fades out, so the neck and shoulders do not move. */
const NECK_FADE = 0.6;

function smooth(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** True when the head size moves anything. */
export function bodyHeadSizeActive(body: BodyAdjustment): boolean {
  return (body.headSize ?? 0) !== 0;
}

/**
 * Adds the head size to the backward map, evaluated at each pixel's current source position like the body blobs. The selected
 * face supplies the eye centre, the face width (the unit of every distance here) and the chin; with no such face nothing moves.
 */
export function applyBodyHeadSize(
  map: { data: Float32Array; width: number; height: number },
  body: BodyAdjustment,
  result: DetectionResult | null,
  selected: number,
): void {
  const points = result?.faces?.[selected];
  const ctx = points && result ? createFaceCtx(points, result) : null;
  const amount = Math.max(-1, Math.min(1, body.headSize ?? 0));
  if (!ctx || amount === 0) return;
  const { topo, W, H, fw } = ctx;
  const eyes = ctx.mid(...topo.eyeOuter, ...topo.eyeInner);
  const chin = (ctx.at(topo.chin).y - eyes.y) * H / fw;
  if (!(chin > 0)) return;
  const k = amount * HEAD_SCALE;
  const { data, width, height } = map;
  for (let i = 0; i < width * height; i += 1) {
    const dx = data[i * 2] - eyes.x, dy = data[i * 2 + 1] - eyes.y;
    const below = dy * H / fw;
    const weight = (1 - smooth(FULL, ZERO, Math.hypot(dx * W / fw, below))) * (1 - smooth(chin, chin + NECK_FADE, below));
    if (weight === 0) continue;
    data[i * 2] = Math.max(0, Math.min(1, data[i * 2] - k * weight * dx));
    data[i * 2 + 1] = Math.max(0, Math.min(1, data[i * 2 + 1] - k * weight * dy));
  }
}
