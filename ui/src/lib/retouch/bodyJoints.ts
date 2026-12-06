import type { Landmark } from "./detectTypes";

/** Body joints named by anatomy and photo side, independent of a detector's numbering. */
export const BODY_JOINT_NAMES = [
  "nose", "leftShoulder", "rightShoulder", "leftElbow", "rightElbow",
  "leftWrist", "rightWrist", "leftHip", "rightHip", "leftKnee", "rightKnee",
  "leftAnkle", "rightAnkle",
] as const;

export type BodyJointName = (typeof BODY_JOINT_NAMES)[number];
export type BodyPoint = Pick<Landmark, "x" | "y"> & Partial<Pick<Landmark, "visibility">>;
export type BodyLandmarkSet<T extends BodyPoint> = Readonly<Record<BodyJointName, T | undefined>>;
export type BodyJointMap<T extends BodyPoint = Landmark> = (name: BodyJointName) => T | undefined;

/** MediaPipe uses right-person first (photo left), matching the face-side contract. */
export function mediapipeBodyJoints<T extends BodyPoint>(pose: readonly T[]): BodyJointMap<T> {
  const points: BodyLandmarkSet<T> = {
    nose: pose[0],
    leftShoulder: pose[11], rightShoulder: pose[12],
    leftElbow: pose[13], rightElbow: pose[14],
    leftWrist: pose[15], rightWrist: pose[16],
    leftHip: pose[23], rightHip: pose[24],
    leftKnee: pose[25], rightKnee: pose[26],
    leftAnkle: pose[27], rightAnkle: pose[28],
  };
  return (name) => points[name];
}
