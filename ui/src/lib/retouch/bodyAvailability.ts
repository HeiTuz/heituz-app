import { mediapipeBodyJoints, type BodyJointName } from "./bodyJoints";
import { BODY_LOCAL_KEYS } from "./bodyBlobs";
import type { Landmark } from "./detectTypes";

const VISIBILITY_MIN = 0.6;

export type BodySliderKey = "torso" | "neckLength" | "waistLength" | "height" | "bodyWidth" | "legs" | "thigh" | "shank" | (typeof BODY_LOCAL_KEYS)[number];

const BOTH_SHOULDERS: BodyJointName[] = ["leftShoulder", "rightShoulder"];
const BOTH_HIPS: BodyJointName[] = ["leftHip", "rightHip"];
const BOTH_KNEES: BodyJointName[] = ["leftKnee", "rightKnee"];
const BOTH_ANKLES: BodyJointName[] = ["leftAnkle", "rightAnkle"];
const TORSO = [...BOTH_SHOULDERS, ...BOTH_HIPS];

/** Joints that must be in the photo for a slider to mean anything: a waist-up shot has no legs to adjust. */
const REQUIRED: Record<BodySliderKey, readonly BodyJointName[]> = {
  torso: TORSO, waistLength: TORSO, bodyWidth: TORSO, chest: TORSO,
  neckLength: BOTH_SHOULDERS, neckWidth: BOTH_SHOULDERS, shoulder: BOTH_SHOULDERS, trapezius: BOTH_SHOULDERS,
  arm: ["leftElbow", "rightElbow"],
  pelvis: BOTH_HIPS,
  legs: [...BOTH_HIPS, ...BOTH_KNEES],
  thigh: [...BOTH_HIPS, ...BOTH_KNEES],
  shank: [...BOTH_KNEES, ...BOTH_ANKLES],
  height: [...TORSO, ...BOTH_KNEES, ...BOTH_ANKLES],
};

export function bodySliderAvailable(pose: readonly Landmark[] | null | undefined, key: BodySliderKey): boolean {
  if (!pose) return false;
  const joint = mediapipeBodyJoints(pose);
  return REQUIRED[key].every((name) => {
    const point = joint(name);
    return !!point && (point.visibility ?? 0) >= VISIBILITY_MIN && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
  });
}
