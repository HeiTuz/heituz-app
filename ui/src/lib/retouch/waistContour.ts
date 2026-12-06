import type { DetectionResult, Landmark, SegmentationMasks } from "./detectTypes";
import { mediapipeBodyJoints } from "./bodyJoints";

interface WaistFrame {
  cx: number;
  cy: number;
  left: number;
  right: number;
  rx: number;
  ry: number;
  gain: number;
}

function visible(point: Landmark | undefined): point is Landmark {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x > 0 && point.x < 1 && point.y > 0 && point.y < 1
    && Number.isFinite(point.visibility) && (point.visibility ?? 0) >= 0.6;
}

function centerPlane(classes: Float32Array[], width: number, row: number, center: number): Float32Array | null {
  const at = row * width + center;
  const plane = classes[4][at] >= 0.6 ? classes[4] : classes[2];
  return plane[at] >= 0.6 ? plane : null;
}

function rowSpan(plane: Float32Array, width: number, row: number, center: number, torsoWidth: number) {
  let left = center, right = center;
  while (left > 0 && plane[row * width + left - 1] >= 0.45) left--;
  while (right < width - 1 && plane[row * width + right + 1] >= 0.45) right++;
  if (left === 0 || right === width - 1) return null;
  const span = (right + 1 - left) / width;
  if (span < torsoWidth * 0.25 || span > torsoWidth * 1.5) return null;
  return { left: left / width, right: (right + 1) / width };
}

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

function torsoEdges(mask: SegmentationMasks, cx: number, cy: number, ry: number, torsoWidth: number) {
  const { width, height, classes } = mask;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || classes.length !== 6) return null;
  for (let index = 0; index < 6; index++) if (classes[index]?.length !== width * height) return null;
  const center = Math.min(width - 1, Math.floor(cx * width));
  const waistRow = Math.min(height - 1, Math.floor(cy * height));
  const halfRows = Math.max(1, Math.round(ry * height * 0.6));
  const lo = Math.max(0, waistRow - halfRows), hi = Math.min(height - 1, waistRow + halfRows);
  let plane: Float32Array | null = null;
  for (let distance = 0; distance <= hi - lo && !plane; distance += 1) {
    for (const row of [waistRow + distance, waistRow - distance]) {
      if (row < lo || row > hi) continue;
      plane = centerPlane(classes, width, row, center);
      if (plane) break;
    }
  }
  if (!plane) return null;
  const spans: { left: number; right: number }[] = [];
  for (let row = lo; row <= hi; row += 1) {
    if (!(plane[row * width + center] >= 0.6)) continue;
    const span = rowSpan(plane, width, row, center, torsoWidth);
    if (span) spans.push(span);
  }
  if (spans.length === 0) return null;
  return { left: median(spans.map((edge) => edge.left)), right: median(spans.map((edge) => edge.right)) };
}

/**
 * waistContourVersion 1, fitted to juri-fullbody-waist-width-*: the reference's bulge peaks at 0.66 of
 * shoulder→hip (not 0.62), spans 0.22 of it each way (not 0.24) and is 5% weaker. The edges are still read at 0.62.
 */
function waistFrame(result: DetectionResult | null, version?: 1): WaistFrame | null {
  if (result?.poses?.length !== 1 || (result.faces?.length ?? 0) > 1 || !result.segmentation) return null;
  const pose = result.poses[0];
  const joints = mediapipeBodyJoints(pose);
  const [a, b, c, d] = [joints("leftShoulder"), joints("rightShoulder"), joints("leftHip"), joints("rightHip")] as const;
  if (!visible(a) || !visible(b) || !visible(c) || !visible(d)) return null;
  const shoulderY = (a.y + b.y) / 2, hipY = (c.y + d.y) / 2;
  const span = hipY - shoulderY;
  const torsoWidth = Math.abs(a.x - b.x);
  if (span < 0.08 || torsoWidth < 0.06 || torsoWidth > 0.7 || Math.abs(c.x - d.x) < 0.035) return null;
  const cy = shoulderY + span * 0.62;
  const cx = (a.x + b.x) * 0.19 + (c.x + d.x) * 0.31;
  const edges = torsoEdges(result.segmentation, cx, cy, span * 0.24, torsoWidth);
  if (!edges || edges.left >= cx || edges.right <= cx) return null;
  const frame = { cx, cy, ...edges, rx: torsoWidth * 0.35, ry: span * 0.24, gain: torsoWidth * 0.06 };
  return version === 1 ? { ...frame, cy: shoulderY + span * 0.66, ry: span * 0.22, gain: torsoWidth * 0.057 } : frame;
}

export function waistContourAvailable(result: DetectionResult | null): boolean {
  return waistFrame(result) !== null;
}

function contribution(frame: WaistFrame, x: number, y: number, side: "left" | "right"): number {
  const distance = side === "left" ? frame.cx - x : x - frame.cx;
  if (distance <= 0) return 0;
  const anchor = frame[side];
  const radius = Math.min(frame.rx, Math.abs(anchor - frame.cx), anchor, 1 - anchor);
  const gain = Math.min(frame.gain, radius * 0.2);
  const r2 = ((x - anchor) / radius) ** 2 + ((y - frame.cy) / frame.ry) ** 2;
  if (r2 >= 1) return 0;
  return gain * (1 - r2) ** 2;
}

export function applyWaistContour(
  map: { data: Float32Array; width: number; height: number },
  left: number, right: number, result: DetectionResult | null, version?: 1,
): void {
  const amount = (value: number) => Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  const l = amount(left), r = amount(right);
  if (l === 0 && r === 0) return;
  const frame = waistFrame(result, version);
  if (!frame) return;
  for (let index = 0; index < map.data.length; index += 2) {
    const x = map.data[index], y = map.data[index + 1];
    const delta = l * contribution(frame, x, y, "left") - r * contribution(frame, x, y, "right");
    if (delta !== 0) map.data[index] = Math.max(0, Math.min(1, x + delta));
  }
}
