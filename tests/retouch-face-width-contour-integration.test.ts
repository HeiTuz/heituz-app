import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceLink, withFaceValue, type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";
import { withPortraitMaster } from "../ui/src/lib/retouch/portraitMaster.ts";
import { MAP_SIZE, minJacobian, realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const neutral = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
const faceWidth = Math.hypot((realLandmarks[454].x - realLandmarks[234].x) * detection.original.width,
  (realLandmarks[454].y - realLandmarks[234].y) * detection.original.height);

function render(face: FaceAdjustment) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map;
}

function delta(map: ReturnType<typeof render>, index: number): [number, number] {
  const p = realLandmarks[index];
  const x = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(p.x * MAP_SIZE - .5)));
  const y = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(p.y * MAP_SIZE - .5)));
  const at = (y * MAP_SIZE + x) * 2;
  return [(neutral.data[at] - map.data[at]) * detection.original.width,
    (neutral.data[at + 1] - map.data[at + 1]) * detection.original.height];
}

it("new width edits reach the jaw and temples without concentrating the whole change on the cheeks", () => {
  for (const value of [-50, 50]) {
    const map = render(withFaceValue(DEFAULT_FACE, "faceWidth", value));
    for (const index of [127, 356, 172, 397]) {
      assert.ok(Math.abs(delta(map, index)[0]) / faceWidth > .0002, `contour ${index} at ${value}`);
    }
    // The the reference face-width exports move the cheeks too (234/454 by 1.6..2.4% of the face width at ±100), but never more
    // than the jaw: the change is not concentrated on the cheeks.
    for (const [cheek, jaw] of [[234, 172], [454, 397]]) {
      assert.ok(Math.abs(delta(map, cheek)[0]) <= Math.abs(delta(map, jaw)[0]) * 1.5, `cheek ${cheek} at ${value}`);
    }
    for (const index of [468, 473, 1, 168, 61, 291, 152, 10]) {
      assert.ok(Math.hypot(...delta(map, index)) < .05, `fixed feature ${index} at ${value}`);
    }
    assert.ok(minJacobian(map) > .3);
  }
});

it("the existing photo-side UI adapter keeps contour edits on the displayed side", () => {
  const split = withFaceLink(DEFAULT_FACE, "faceWidth", false);
  const left = render(withFaceValue(split, "faceWidth", 50, "right"));
  const right = render(withFaceValue(split, "faceWidth", 50, "left"));
  assert.ok(delta(left, 234)[0] < 0);
  assert.ok(delta(right, 454)[0] > 0);
  for (const index of [454, 356, 397]) assert.deepEqual(delta(left, index), [0, 0]);
  for (const index of [234, 127, 172]) assert.deepEqual(delta(right, index), [0, 0]);
});

function unchangedHalf(before: ReturnType<typeof render>, after: ReturnType<typeof render>, edited: "left" | "right"): void {
  const centre = (realLandmarks[234].x + realLandmarks[454].x) / 2;
  let differences = 0;
  for (let y = 0; y < MAP_SIZE; y++) for (let x = 0; x < MAP_SIZE; x++) {
    const photoLeft = (x + .5) / MAP_SIZE < centre;
    if (photoLeft !== (edited === "left")) continue;
    const offset = (y * MAP_SIZE + x) * 2;
    if (before.data[offset] !== after.data[offset] || before.data[offset + 1] !== after.data[offset + 1]) differences++;
  }
  assert.equal(differences, 0, `retained half after editing ${edited}`);
}

for (const version of [1, 2, 3]) for (const side of ["left", "right"] as const) {
  it(`keeps the entire opposite half byte-identical when ${side} width upgrades from version ${version}`, () => {
    for (const value of [-100, -50, 50, 100]) {
      const old = withFaceLink(normalizeFace({ faceWidthVersion: version, values: { faceWidth: value } }), "faceWidth", false);
      const edited = withFaceValue(old, "faceWidth", value, side);
      unchangedHalf(render(old), render(edited), side);
    }
  });
}

it("master scaling keeps the retained half on the scaled legacy calculation", () => {
  const old = withFaceLink(normalizeFace({ faceWidthVersion: 3, values: { faceWidth: 50 } }), "faceWidth", false);
  const baseline = { ...DEFAULT_RECIPE, face: old };
  const revised = { ...baseline, face: withFaceValue(old, "faceWidth", 60, "left") };
  const reference = withPortraitMaster(baseline, 50);
  const actual = withPortraitMaster(revised, 50);
  unchangedHalf(render(reference.face), render(actual.face), "left");
});
