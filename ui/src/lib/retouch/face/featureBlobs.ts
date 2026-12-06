import { kernel, type BlobFrame, type FittedBlob, type PixelPoint } from "../bodyBlobGeometry";
import type { DetectionResult } from "../detectTypes";
import { faceValue, RIGID_FEATURE_KEYS, type FaceAdjustment, type FaceKey } from "../faceKeys";
import { FACE_BLOB_SPECS, FACE_BLOB_SPECS_V4, faceBlobFrames } from "./featureBlobGeometry";
import { REFERENCE_FEATURE_BLOBS, REFERENCE_FEATURE_BLOBS_V4 } from "./referenceFeatureBlobs";
import { foldFreeScale } from "../warpFold";
import { MEDIAPIPE_478 } from "./topology";
import { sampleWeight, type WeightGrid } from "./weights";

/**
 * Brows, eye width and inner corner, iris, nose bridge, size and tip, forehead, hairline and chin shape drawn with blobs
 * fitted to the reference build 718 face exports (scripts/fit-reference-face-blobs.mjs), for recipes with `featureVersion: 2`;
 * version 4 adds or replaces the keys in FACE_BLOB_SPECS_V4. A key end without a fit keeps its handle. The slider scales
 * the fitted move linearly; paired blobs take the value of their side of the face.
 */
const FEATURE_KEYS = [...new Set([...Object.keys(REFERENCE_FEATURE_BLOBS), ...Object.keys(REFERENCE_FEATURE_BLOBS_V4)])] as FaceKey[];
/** The blobs are scaled down until the warp they join keeps this much local area everywhere (as the contour rule). */
const MIN_JACOBIAN = 0.25;
/** Largest linear coefficient a fitted blob may apply; only brow thickness's overfitted second blob and the old forehead height blobs exceed it. */
const MAX_COEFFICIENT = 0.36;
/** Keys whose move stops short of the iris: it stays rigid inside GUARD x its radius and the move fades in by GUARD x FEATHER x radius. The lids sit at 0.6-0.9 radius, so the guard ends inside them. */
const IRIS_RIGID_KEYS: readonly FaceKey[] = ["eyeHeight", "eyeWidth"];
const IRIS_GUARD = 0.6, IRIS_FEATHER = 1.5;
const clampCoefficient = (m: number) => Math.max(-MAX_COEFFICIENT, Math.min(MAX_COEFFICIENT, m));

/** The spec and fitted ends that draw `key` at this featureVersion, if blobs draw it at all. */
function blobTemplate(face: FaceAdjustment, key: FaceKey) {
  if (face.rigidFeatureVersion === 1 && RIGID_FEATURE_KEYS.includes(key)) return undefined;
  const version = face.featureVersion ?? 0;
  const v4 = FACE_BLOB_SPECS_V4[key];
  if (version >= 4 && v4) return { spec: v4, template: REFERENCE_FEATURE_BLOBS_V4[key] };
  const spec = FACE_BLOB_SPECS[key];
  if (!spec || version < (spec.since ?? 2)) return undefined;
  return { spec, template: REFERENCE_FEATURE_BLOBS[key] };
}

/** True when blobs draw this key at this ImgGen2 slider value (-1..1). */
export function usesFeatureBlobs(face: FaceAdjustment, key: FaceKey, value: number): boolean {
  const template = blobTemplate(face, key)?.template;
  return !!template && !!(value < 0 ? template.negative : template.positive);
}

/** Adds every active blob to a backward map (normalized x, y per cell), evaluated at each cell's current source position. */
export function applyFeatureBlobs(data: Float32Array, width: number, height: number, face: FaceAdjustment, detection: DetectionResult, person?: WeightGrid): void {
  if ((face.featureVersion ?? 0) < 2) return;
  const landmarks = detection.faces?.[face.selected];
  if (!landmarks) return;
  const W = detection.original.width, H = detection.original.height;
  const points: PixelPoint[] = landmarks.map((p) => ({ x: p.x * W, y: p.y * H }));
  const placed: { key: FaceKey; frame: BlobFrame; blob: FittedBlob; scale: number }[] = [];
  for (const key of FEATURE_KEYS) {
    const { spec, template } = blobTemplate(face, key) ?? {};
    if (!spec || !template) continue;
    // Photo left is the person's right side.
    const sides = [{ index: 0, value: faceValue(face, key, "right") / 100 }, { index: 1, value: faceValue(face, key, "left") / 100 }];
    for (const side of sides) {
      if (side.value === 0) continue;
      const blobs = template[side.value < 0 ? "negative" : "positive"];
      if (!blobs) continue;
      blobs.forEach((blob, i) => {
        const blobSpec = spec.blobs[i];
        const frames = faceBlobFrames(points, blobSpec, blob.ou, blob.ov);
        const frame = "center" in blobSpec ? (side.index === 1 ? frames[0] : undefined) : frames.length === 2 ? frames[side.index] : undefined;
        if (frame) placed.push({ key, frame, blob: { ...blob, m: blob.m.map(clampCoefficient) as unknown as FittedBlob["m"] }, scale: Math.abs(side.value) });
      });
    }
  }
  if (!placed.length) return;
  const irises = landmarks.length > MEDIAPIPE_478.irisRing[1][3] ? MEDIAPIPE_478.iris.map((center, side) => {
    const c = points[center], ring = MEDIAPIPE_478.irisRing[side];
    return { c, r: ring.reduce((sum, i) => sum + Math.hypot(points[i].x - c.x, points[i].y - c.y), 0) / ring.length };
  }) : [];
  const total = new Float32Array(width * height * 2);
  // Each key joins the warp on its own fold-free scale, so a strong key never weakens another.
  const delta = new Float32Array(width * height * 2);
  for (const key of new Set(placed.map((p) => p.key))) {
    const rigid = IRIS_RIGID_KEYS.includes(key) ? irises : [];
    const own = placed.filter((p) => p.key === key);
    delta.fill(0);
    for (let i = 0; i < width * height; i += 1) {
      const sx = data[i * 2] * W, sy = data[i * 2 + 1] * H;
      let keep = 1;
      for (const { c, r } of rigid) {
        const t = Math.max(0, Math.min(1, (Math.hypot(sx - c.x, sy - c.y) / r - IRIS_GUARD) / (IRIS_GUARD * (IRIS_FEATHER - 1))));
        keep *= t * t * (3 - 2 * t);
      }
      if (keep === 0) continue;
      let dx = 0, dy = 0;
      for (const { frame, blob, scale } of own) {
        const reach = blob.r * frame.h;
        const ox = sx - frame.cx, oy = sy - frame.cy;
        if (ox > reach || ox < -reach || oy > reach || oy < -reach) continue;
        const u = (ox * frame.eu.x + oy * frame.eu.y) / frame.h, v = (ox * frame.ev.x + oy * frame.ev.y) / frame.h;
        const w = kernel(Math.hypot(u, v) / blob.r) * scale * keep;
        if (w === 0) continue;
        const m = blob.m;
        const du = w * (blob.t[0] + m[0] * u + m[1] * v), dv = w * (blob.t[1] + m[2] * u + m[3] * v);
        dx += frame.h * (du * frame.eu.x + dv * frame.ev.x);
        dy += frame.h * (du * frame.eu.y + dv * frame.ev.y);
      }
      if (dx === 0 && dy === 0) continue;
      const weight = person ? sampleWeight(person, data[i * 2], data[i * 2 + 1]) : 1;
      delta[i * 2] = dx * weight;
      delta[i * 2 + 1] = dy * weight;
    }
    const keyScale = foldFreeScale(data, delta, width, height, W, H, MIN_JACOBIAN);
    for (let i = 0; i < delta.length; i += 1) total[i] += keyScale * delta[i];
  }
  // Safety net: the keys together must not fold either.
  const scale = foldFreeScale(data, total, width, height, W, H, MIN_JACOBIAN);
  for (let i = 0; i < width * height; i += 1) {
    if (total[i * 2] === 0 && total[i * 2 + 1] === 0) continue;
    data[i * 2] = Math.max(0, Math.min(1, data[i * 2] + scale * total[i * 2] / W));
    data[i * 2 + 1] = Math.max(0, Math.min(1, data[i * 2 + 1] + scale * total[i * 2 + 1] / H));
  }
}

