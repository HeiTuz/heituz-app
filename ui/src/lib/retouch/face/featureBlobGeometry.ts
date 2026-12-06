import type { FaceKey } from "../faceKeys";
import type { BlobFrame, FittedBlob, PixelPoint } from "../bodyBlobGeometry";
import { MEDIAPIPE_478, type FaceTopology } from "./topology";

/**
 * Placement of the face feature blobs shared by the engine (featureBlobs.ts) and the fitter
 * (scripts/fit-reference-face-blobs.mjs). A paired blob sits at a MediaPipe face landmark on each side (the person's right,
 * photo left, first) and mirrors; a centre blob sits once on the midline. The frame's u axis runs along the eye line
 * (away from the face centre for paired blobs, to the photo right for centre ones), v points down, and the unit is the
 * face width (landmarks 234..454).
 */
export type FaceBlobSpec = { pair: readonly [number, number] } | { center: number };

export interface FaceBlobKeySpec {
  /** The the reference export name each end was fitted to (juri-frontal-<name>-<m|p>100.png). */
  reference: string;
  since?: 2 | 3;
  blobs: FaceBlobSpec[];
}

export function faceBlobSpecsFor(t: FaceTopology): Partial<Record<FaceKey, FaceBlobKeySpec>> {
  return {
    browThickness: { reference: "browthick", blobs: [{ pair: t.browPeak }, { pair: t.browMid }] },
    browTilt: { reference: "browtilt", blobs: [{ pair: t.browOuter }, { pair: t.browInner }] },
    browPosition: { reference: "browpos", blobs: [{ pair: t.browPeak }, { pair: t.browHigh }] },
    browDistance: { reference: "browdist", blobs: [{ pair: t.browInnerUpper }, { pair: t.browPeak }] },
    eyeWidth: { reference: "eyewidth", blobs: [{ pair: t.eyeOuter }, { pair: t.eyeInner }] },
    eyeInner: { reference: "eyeinner", blobs: [{ pair: t.eyeInner }] },
    eyeballSize: { reference: "pupil", blobs: [{ pair: t.iris }] },
    noseBridge: { reference: "nosebridge", blobs: [{ center: t.noseBridgeTop }, { center: t.noseBridge }] },
    noseSize: { reference: "nosesize", blobs: [{ center: t.noseTip }, { pair: t.noseWing }] },
    noseTip: { reference: "nosetip", blobs: [{ center: t.noseTip }] },
    foreheadHeight: { reference: "foreheadh", blobs: [{ center: t.foreheadTop }, { center: t.foreheadMid }] },
    foreheadWidth: { reference: "foreheadw", blobs: [{ pair: t.foreheadSide }, { pair: t.foreheadSideUpper }] },
    hairline: { reference: "hairline", blobs: [{ center: t.foreheadTop }, { pair: t.hairlineSide }] },
    chinShape: { reference: "chinshape", blobs: [{ center: t.chin }, { pair: t.chinSides[1] }] },
    eyeTilt: { reference: "eyeangle", since: 3, blobs: [{ pair: t.eyeOuter }, { pair: t.eyeInner }] },
  };
}

export const FACE_BLOB_SPECS = faceBlobSpecsFor(MEDIAPIPE_478);

/**
 * Keys drawn with blobs from featureVersion 4, replacing their FACE_BLOB_SPECS entry (foreheadHeight) or their handle
 * there. Their fit drops isolated and spiky flow cells first (scripts/fit-reference-face-blobs.mjs, despike).
 */
export function faceBlobSpecsV4For(t: FaceTopology): Partial<Record<FaceKey, FaceBlobKeySpec>> {
  return {
    eyeDistance: { reference: "eyegap", blobs: [{ pair: t.eyeOuter }, { pair: t.eyeInner }] },
    eyePosition: { reference: "eyepos", blobs: [{ pair: t.eyeOuter }, { pair: t.eyeInner }] },
    browArch: { reference: "browshape", blobs: [{ pair: t.browPeak }, { pair: t.browMid }] },
    foreheadHeight: { reference: "foreheadh", blobs: [{ center: t.foreheadMid }, { pair: t.hairlineSide }, { pair: t.foreheadSideUpper }] },
    eyeHeight: { reference: "eyeheight", blobs: [{ pair: t.iris }] },
  };
}

export const FACE_BLOB_SPECS_V4 = faceBlobSpecsV4For(MEDIAPIPE_478);

export type { FittedBlob };

/** Every frame of one blob: two mirrored ones for a pair, one for a centre blob; empty when a landmark is missing. */
export function faceBlobFrames(points: readonly PixelPoint[], spec: FaceBlobSpec, ou: number, ov: number, t: FaceTopology = MEDIAPIPE_478): BlobFrame[] {
  const a = points[t.widthEnds[0]], b = points[t.widthEnds[1]];
  const rightEye = mid(points[t.eyeOuter[0]], points[t.eyeInner[0]]), leftEye = mid(points[t.eyeOuter[1]], points[t.eyeInner[1]]);
  if (!a || !b || !rightEye || !leftEye) return [];
  const h = Math.hypot(b.x - a.x, b.y - a.y);
  const length = Math.hypot(leftEye.x - rightEye.x, leftEye.y - rightEye.y);
  if (!(h > 1) || !(length > 1)) return [];
  const e = { x: (leftEye.x - rightEye.x) / length, y: (leftEye.y - rightEye.y) / length };
  const ev = { x: -e.y, y: e.x };
  const place = (base: PixelPoint | undefined, eu: { x: number; y: number }): BlobFrame | null => base
    ? { cx: base.x + h * (ou * eu.x + ov * ev.x), cy: base.y + h * (ou * eu.y + ov * ev.y), h, eu, ev } : null;
  const frames = "center" in spec
    ? [place(points[spec.center], e)]
    : [place(points[spec.pair[0]], { x: -e.x, y: -e.y }), place(points[spec.pair[1]], e)];
  return frames.filter((frame): frame is BlobFrame => frame !== null);
}

function mid(p: PixelPoint | undefined, q: PixelPoint | undefined): PixelPoint | null {
  return p && q ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } : null;
}
