import assert from "node:assert/strict";
import { it } from "node:test";
import { bodySliderAvailable } from "../ui/src/lib/retouch/bodyAvailability.ts";
import type { Landmark } from "../ui/src/lib/retouch/detectTypes.ts";

const pose = (visible: readonly number[]): Landmark[] => Array.from({ length: 33 }, (_, i) => ({ x: 0.5, y: 0.5, z: 0, visibility: visible.includes(i) ? 1 : 0 }));
const WAIST_UP = [0, 11, 12, 13, 14, 23, 24];
const FULL = [...WAIST_UP, 25, 26, 27, 28];

it("a waist-up photo offers the torso and not the legs", () => {
  const shot = pose(WAIST_UP);
  for (const key of ["torso", "shoulder", "arm", "bodyWidth"] as const) assert.equal(bodySliderAvailable(shot, key), true, key);
  for (const key of ["legs", "thigh", "shank", "height"] as const) assert.equal(bodySliderAvailable(shot, key), false, key);
});

it("a full-body photo offers the legs and height", () => {
  for (const key of ["legs", "thigh", "shank", "height"] as const) assert.equal(bodySliderAvailable(pose(FULL), key), true, key);
});

it("a joint off the photo counts as missing, and no pose offers nothing", () => {
  const offFrame = pose(FULL);
  offFrame[27] = { ...offFrame[27], y: 1.2 };
  assert.equal(bodySliderAvailable(offFrame, "shank"), false);
  assert.equal(bodySliderAvailable(null, "torso"), false);
});
