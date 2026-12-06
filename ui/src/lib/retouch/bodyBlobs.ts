import type { BodyAdjustment } from "./bodyWarp";
import { BODY_BLOB_SPECS, blobFrame, kernel, type BodyBlobKey, type PixelPoint } from "./bodyBlobGeometry";
import type { DetectionResult } from "./detectTypes";
import { REFERENCE_BODY_BLOBS } from "./referenceBodyBlobs";
import { foldFreeScale } from "./warpFold";

/**
 * the reference shoulder (411/412), trapezius, neck width (413/414), chest (403), hips (404), arm (400), thigh and calf width:
 * local moves around the pose, drawn as mirrored blobs fitted to the build 718 exports (scripts/fit-reference-body-blobs.mjs).
 * Unipolar keys run 0..1; chest, arm, thigh and shank are -1..1 with one fit per end. The slider scales the fitted move
 * linearly.
 */
export const BODY_BLOB_MIN: Record<BodyBlobKey, -1 | 0> = { shoulder: 0, trapezius: 0, neckWidth: 0, chest: -1, pelvis: 0, arm: -1, thigh: -1, shank: -1 };
export const BODY_BLOB_KEYS = Object.keys(BODY_BLOB_MIN) as BodyBlobKey[];
/** Thigh and shank are older keys: drawn here only with `legWidthVersion: 1`, otherwise by bodyWidth.ts. */
const LEG_KEYS = new Set<BodyBlobKey>(["thigh", "shank"]);
/** The keys this module adds to the panel. */
export const BODY_LOCAL_KEYS = BODY_BLOB_KEYS.filter((key): key is Exclude<BodyBlobKey, "thigh" | "shank"> => !LEG_KEYS.has(key));
/**
 * Overlapping blobs (arm against hips or thighs with the arms down) can push one cell both ways; the summed move is then
 * scaled down until the map keeps this much local area, as the face blobs do. Moves that do not fold are applied as is.
 */
const MIN_JACOBIAN = 0.25;
/** The fitted hip move reads as a lump on loose clothes at full travel. */
const BLOB_GAIN: Partial<Record<BodyBlobKey, number>> = { pelvis: 0.55 };

function amount(body: BodyAdjustment, key: BodyBlobKey): number {
  if (LEG_KEYS.has(key) && body.legWidthVersion !== 1) return 0;
  const value = body[key];
  return typeof value === "number" && Number.isFinite(value) ? Math.max(BODY_BLOB_MIN[key], Math.min(1, value)) : 0;
}

export function bodyBlobsActive(body: BodyAdjustment): boolean {
  return BODY_BLOB_KEYS.some((key) => amount(body, key) !== 0);
}

/** Adds every active blob to the backward map, evaluated at each pixel's current source position. */
export function applyBodyBlobs(map: { data: Float32Array; width: number; height: number }, body: BodyAdjustment, result: DetectionResult | null): void {
  const pose = result?.poses?.[0];
  if (!pose || !bodyBlobsActive(body)) return;
  const W = result.original.width, H = result.original.height;
  const points: PixelPoint[] = pose.map((p) => ({ x: p.x * W, y: p.y * H, visibility: p.visibility }));
  const placed = [];
  for (const key of BODY_BLOB_KEYS) {
    const value = amount(body, key);
    if (value === 0) continue;
    const blobs = REFERENCE_BODY_BLOBS[key][value < 0 ? "negative" : "positive"];
    if (!blobs) continue;
    for (const [index, blob] of blobs.entries()) {
      for (const side of [-1, 1] as const) {
        const frame = blobFrame(points, BODY_BLOB_SPECS[key].blobs[index], side, blob.ou, blob.ov);
        if (frame) placed.push({ frame, blob, scale: Math.abs(value) * (BLOB_GAIN[key] ?? 1), reach: blob.r * frame.h });
      }
    }
  }
  if (!placed.length) return;
  const { data, width, height } = map;
  const delta = new Float64Array(width * height * 2);
  for (let i = 0; i < width * height; i += 1) {
    const sx = data[i * 2] * W, sy = data[i * 2 + 1] * H;
    let dx = 0, dy = 0;
    for (const { frame, blob, scale, reach } of placed) {
      const ox = sx - frame.cx, oy = sy - frame.cy;
      if (ox > reach || ox < -reach || oy > reach || oy < -reach) continue;
      const u = (ox * frame.eu.x + oy * frame.eu.y) / frame.h, v = (ox * frame.ev.x + oy * frame.ev.y) / frame.h;
      const w = kernel(Math.hypot(u, v) / blob.r) * scale;
      if (w === 0) continue;
      const du = w * (blob.t[0] + blob.m[0] * u + blob.m[1] * v), dv = w * (blob.t[1] + blob.m[2] * u + blob.m[3] * v);
      dx += frame.h * (du * frame.eu.x + dv * frame.ev.x);
      dy += frame.h * (du * frame.eu.y + dv * frame.ev.y);
    }
    delta[i * 2] = dx;
    delta[i * 2 + 1] = dy;
  }
  const fold = foldFreeScale(data, delta, width, height, W, H, MIN_JACOBIAN);
  for (let i = 0; i < width * height; i += 1) {
    const dx = delta[i * 2], dy = delta[i * 2 + 1];
    if (dx === 0 && dy === 0) continue;
    data[i * 2] = Math.max(0, Math.min(1, data[i * 2] + fold * dx / W));
    data[i * 2 + 1] = Math.max(0, Math.min(1, data[i * 2 + 1] + fold * dy / H));
  }
}
