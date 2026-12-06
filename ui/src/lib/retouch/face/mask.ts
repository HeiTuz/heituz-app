import type { Landmark, SegmentationMasks } from "../detectTypes";

export function smooth(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

export function probability(mask: SegmentationMasks, kind: number, x: number, y: number): number {
  const px = Math.max(0, Math.min(mask.width - 1, x * mask.width - 0.5));
  const py = Math.max(0, Math.min(mask.height - 1, y * mask.height - 0.5));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(mask.width - 1, x0 + 1);
  const y1 = Math.min(mask.height - 1, y0 + 1);
  const data = mask.classes[kind];
  const a = data[y0 * mask.width + x0] * (1 - (px - x0)) + data[y0 * mask.width + x1] * (px - x0);
  const b = data[y1 * mask.width + x0] * (1 - (px - x0)) + data[y1 * mask.width + x1] * (px - x0);
  return a * (1 - (py - y0)) + b * (py - y0);
}

/**
 * Only confident face skin or hair may move; clothes, hands and misclassified background stay put. Hair counts as
 * foreground for every key, which the hairline and forehead keys rely on to move hair above the face mesh.
 */
export function faceMaskWeight(mask: SegmentationMasks, x: number, y: number): number {
  const foreground = Math.max(probability(mask, 1, x, y), probability(mask, 3, x, y));
  const outside = Math.max(
    probability(mask, 0, x, y), probability(mask, 2, x, y),
    probability(mask, 4, x, y), probability(mask, 5, x, y),
  );
  return smooth((foreground - outside - 0.05) / 0.5);
}

/** A hand over a landmark (visible hand class above face skin, or a wrist next to it) leaves the handle at 15%. */
export function occlusion(mask: SegmentationMasks, point: Landmark, wrists: readonly Landmark[]): number {
  const face = probability(mask, 3, point.x, point.y);
  const hand = probability(mask, 2, point.x, point.y);
  const nearWrist = wrists.some((wrist) => (wrist.visibility ?? 0) > 0.5
    && Math.hypot(wrist.x - point.x, wrist.y - point.y) < 0.12);
  return hand > face || nearWrist ? 0.15 : 1;
}
