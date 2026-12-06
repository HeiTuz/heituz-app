/**
 * Placement of the local body blobs shared by the engine (bodyBlobs.ts) and the fitter (scripts/fit-reference-body-blobs.mjs).
 * A blob sits at a pose joint or along a limb segment. Its frame has u pointing away from the body and v down the
 * shoulder line normal (joints) or along the segment (limbs), and its unit is half the shoulder span, so both sides of
 * the body share one set of fitted values.
 */
import { mediapipeBodyJoints } from "./bodyJoints";
export type BodyBlobKey = "shoulder" | "trapezius" | "neckWidth" | "chest" | "pelvis" | "arm" | "thigh" | "shank";
type Joint = "shoulder" | "elbow" | "wrist" | "hip" | "knee" | "ankle";
export type BlobSpec = { at: Joint } | { from: Joint; to: Joint; t: number };

const JOINT_NAMES = {
  shoulder: ["leftShoulder", "rightShoulder"], elbow: ["leftElbow", "rightElbow"], wrist: ["leftWrist", "rightWrist"],
  hip: ["leftHip", "rightHip"], knee: ["leftKnee", "rightKnee"], ankle: ["leftAnkle", "rightAnkle"],
} as const;

/**
 * The the reference export each end was fitted to (juri-fullbody-<file>.png), and the blobs. Thigh
 * and shank keep the ImgGen2 sign (+ narrower), so their positive end is the reference -100 export.
 */
export const BODY_BLOB_SPECS: Record<BodyBlobKey, { files: Partial<Record<"negative" | "positive", string>>; blobs: BlobSpec[] }> = {
  shoulder: { files: { positive: "shoulder-p100" }, blobs: [{ at: "shoulder" }] },
  trapezius: { files: { positive: "trap-p100" }, blobs: [{ at: "shoulder" }] },
  neckWidth: { files: { positive: "neck-width-p100" }, blobs: [{ at: "shoulder" }] },
  chest: { files: { negative: "chest-m100", positive: "chest-p100" }, blobs: [{ at: "shoulder" }] },
  pelvis: { files: { positive: "pelvis-p100" }, blobs: [{ at: "hip" }, { at: "hip" }] },
  arm: {
    files: { negative: "arm-m100", positive: "arm-p100" },
    blobs: [{ from: "shoulder", to: "elbow", t: 0.5 }, { from: "elbow", to: "wrist", t: 0 }, { from: "elbow", to: "wrist", t: 0.6 }],
  },
  thigh: { files: { negative: "thigh-p100", positive: "thigh-m100" }, blobs: [{ from: "hip", to: "knee", t: 0.3 }, { from: "hip", to: "knee", t: 0.75 }] },
  // One blob: the calf export has little texture, and a second one overfits it and folds the map.
  shank: { files: { negative: "calf-p100", positive: "calf-m100" }, blobs: [{ from: "knee", to: "ankle", t: 0.5 }] },
};

export interface FittedBlob {
  /** Centre offset from the joint or segment point, in the blob frame (half shoulder spans). */
  ou: number; ov: number;
  /** Kernel radius in half shoulder spans. */
  r: number;
  /** Backward translation (u, v) and row-major linear part, in the blob frame, at slider 100. */
  t: readonly [number, number];
  m: readonly [number, number, number, number];
}

export interface PixelPoint { x: number; y: number; visibility?: number }
export interface BlobFrame { cx: number; cy: number; h: number; eu: { x: number; y: number }; ev: { x: number; y: number } }

const VISIBILITY_MIN = 0.6;
const seen = (p: PixelPoint | undefined): p is PixelPoint => !!p && (p.visibility ?? 1) >= VISIBILITY_MIN;

/** Compact kernel (1 - d^2)^2 of a distance in radii. */
export function kernel(distance: number): number {
  if (distance >= 1) return 0;
  const a = 1 - distance * distance;
  return a * a;
}

/** The frame of one blob on one side (-1 photo left, 1 photo right), in pixels; null when a joint is not visible. */
export function blobFrame(pose: readonly PixelPoint[], spec: BlobSpec, side: -1 | 1, ou: number, ov: number): BlobFrame | null {
  const joints = mediapipeBodyJoints(pose);
  const left = joints("rightShoulder"), right = joints("leftShoulder");
  if (!seen(left) || !seen(right)) return null;
  const h = Math.hypot(right.x - left.x, right.y - left.y) / 2;
  if (!(h > 1)) return null;
  const pick = (joint: Joint) => joints(JOINT_NAMES[joint][side < 0 ? 1 : 0]);
  let base: { x: number; y: number };
  let eu: { x: number; y: number };
  let ev: { x: number; y: number };
  if ("at" in spec) {
    const point = pick(spec.at);
    if (!seen(point)) return null;
    const e = { x: (right.x - left.x) / (2 * h), y: (right.y - left.y) / (2 * h) };
    base = point;
    eu = { x: side * e.x, y: side * e.y };
    ev = { x: -e.y, y: e.x };
  } else {
    const a = pick(spec.from), b = pick(spec.to);
    if (!seen(a) || !seen(b)) return null;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(length > 1)) return null;
    ev = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    eu = { x: ev.y, y: -ev.x };
    if (eu.x * side < 0) eu = { x: -eu.x, y: -eu.y };
    base = { x: a.x + (b.x - a.x) * spec.t, y: a.y + (b.y - a.y) * spec.t };
  }
  return { cx: base.x + h * (ou * eu.x + ov * ev.x), cy: base.y + h * (ou * eu.y + ov * ev.y), h, eu, ev };
}
