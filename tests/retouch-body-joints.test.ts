import assert from "node:assert/strict";
import { it } from "node:test";
import { BODY_JOINT_NAMES, mediapipeBodyJoints } from "../ui/src/lib/retouch/bodyJoints.ts";
import type { Landmark } from "../ui/src/lib/retouch/detectTypes.ts";

const point = (x: number): Landmark => ({ x, y: 0, z: 0, visibility: 1 });

it("translates every required body joint from MediaPipe without changing points or visibility", () => {
  const pose = Array.from({ length: 33 }, (_, index) => point(index / 100));
  pose[15]!.visibility = 0;
  const joints = mediapipeBodyJoints(pose);
  const expected = {
    nose: 0, leftShoulder: 11, rightShoulder: 12, leftElbow: 13, rightElbow: 14,
    leftWrist: 15, rightWrist: 16, leftHip: 23, rightHip: 24, leftKnee: 25, rightKnee: 26,
    leftAnkle: 27, rightAnkle: 28,
  };
  for (const name of BODY_JOINT_NAMES) assert.equal(joints(name), pose[expected[name]], name);
  assert.equal(joints("leftWrist")?.visibility, 0);
  assert.equal(mediapipeBodyJoints([])("nose"), undefined);
});
