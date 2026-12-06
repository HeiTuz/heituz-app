import type { FaceAdjustment, FaceKey } from "../faceKeys";

/**
 * Per-end slider gains for mouth, nose and eye keys, applied when a recipe opts in with `featureVersion: 1`. The handle
 * builders keep their original coefficients so saved recipes render as before; the gain scales the slider value that
 * reaches them. Each gain brings the ImgGen2 backward-map magnitude to the reference build 718 endpoint export
 * (frontal).
 */
export const REFERENCE_FEATURE_GAINS: Partial<Record<FaceKey, { negative: number; positive: number }>> = {
  mouthSize: { negative: 1, positive: 0.53 },
  mouthWidth: { negative: 0.7, positive: 0.7 },
  mouthVertical: { negative: 0.3, positive: 0.266 },
  mouthShift: { negative: 0.654, positive: 0.694 },
  mouthTilt: { negative: 1.25, positive: 1.25 },
  noseSize: { negative: 0.62, positive: 0.67 },
  noseLength: { negative: 0.258, positive: 0.81 },
  noseShift: { negative: 0.298, positive: 0.34 },
  noseWidth: { negative: 0.222, positive: 0.176 },
  noseTip: { negative: 1.4, positive: 1.4 },
  eyeSize: { negative: 1, positive: 1.49 },
  eyeOuter: { negative: 1, positive: 0.238 },
  eyeTilt: { negative: 0.61, positive: 0.63 },
  eyePosition: { negative: 1, positive: 0.69 },
};

/** The slider value (−1..1) the builder sees: unchanged without `featureVersion` 1 or later. */
export function featureInput(face: FaceAdjustment, key: FaceKey, value: number): number {
  const gain = (face.featureVersion ?? 0) >= 1 ? REFERENCE_FEATURE_GAINS[key] : undefined;
  if (!gain) return value;
  return value * (value < 0 ? gain.negative : gain.positive);
}
