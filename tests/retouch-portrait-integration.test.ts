import { test } from "node:test";
import assert from "node:assert/strict";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { FACE_KEYS, normalizeFace, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { matchingPose } from "../ui/src/lib/retouch/face/context.ts";
import { neckAvailable } from "../ui/src/lib/retouch/face/availability.ts";
import { forwardLandmark } from "../ui/src/lib/retouch/landmarkWarp.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { readRecipe, DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";
import { realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";
import type { Landmark } from "../ui/src/lib/retouch/detectTypes.ts";

const keys = ["neckLeft", "neckRight", "doubleChin", "cheekPlump", "foreheadPlump", "headZoom"] as const;
const size = 192;
function detectionWithNeck() {
  const d = realDetection(), chin = realLandmarks[152];
  const fw = Math.abs(realLandmarks[454].x - realLandmarks[234].x);
  const fy = fw * d.original.width / d.original.height;
  const cx = (realLandmarks[454].x + realLandmarks[234].x) / 2;
  const pose: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  pose[0] = { ...realLandmarks[1], visibility: 1 };
  pose[11] = { x: cx + fw, y: chin.y + fy * 0.85, z: 0, visibility: 1 };
  pose[12] = { x: cx - fw, y: chin.y + fy * 0.85, z: 0, visibility: 1 };
  d.poses = [pose]; d.kinds.push("pose");
  const mask = d.segmentation;
  assert.ok(mask);
  for (let y = 0; y < mask.height; y++) for (let x = 0; x < mask.width; x++) {
    const px = (x + 0.5) / mask.width, py = (y + 0.5) / mask.height;
    if (Math.abs(px - cx) < fw * 0.5 && py > chin.y && py < chin.y + fy * 0.8) {
      const i = y * mask.width + x; for (const plane of mask.classes) plane[i] = 0; mask.classes[2][i] = 1;
    }
  }
  return d;
}

function map(values: Partial<Record<FaceKey, number>>) {
  const d = detectionWithNeck(), result = bodyDisplacement(DEFAULT_BODY, size, size);
  applyFaceWarp(result.data, size, size, normalizeFace({ values }), d);
  return { result, detection: d };
}

test("R11 keys survive JSON restore and zero preserves every original key", () => {
  const recipe = structuredClone(DEFAULT_RECIPE);
  recipe.face = normalizeFace({ values: { neckLeft: -70, neckRight: 20, doubleChin: 80, cheekPlump: 40, foreheadPlump: 65, headZoom: -33, faceHighlight: 90, smile: 55 } });
  assert.deepEqual(readRecipe(JSON.parse(JSON.stringify(recipe))), recipe);
  const baseline = bodyDisplacement(DEFAULT_BODY, size, size);
  assert.deepEqual(map({}).result.data, baseline.data);
});

test("pose matching uses the nearest face and refuses hidden shoulders", () => {
  const d = detectionWithNeck();
  assert.ok(matchingPose(realLandmarks, d));
  const other = realLandmarks.map((p) => ({ ...p, x: p.x - 0.3 }));
  d.faces = [other, realLandmarks];
  assert.equal(matchingPose(other, d), null);
  assert.ok(matchingPose(realLandmarks, d));
  assert.ok(d.poses);
  d.poses[0][11].visibility = 0;
  assert.equal(matchingPose(realLandmarks, d), null);
});

test("neck controls require movable skin and stay disabled under hair or missing pose", () => {
  const d = detectionWithNeck();
  assert.equal(neckAvailable("neckLeft", 0, d), true);
  assert.equal(neckAvailable("neckRight", 0, d), true);
  assert.ok(d.segmentation);
  d.segmentation.classes[2].fill(0); d.segmentation.classes[3].fill(0); d.segmentation.classes[1].fill(1);
  assert.equal(neckAvailable("neckLeft", 0, d), false);
  assert.equal(neckAvailable("neckRight", 0, d), false);
  assert.equal(neckAvailable("neckLeft", 0, realDetection()), false);
});

for (const key of keys) test(`${key} changes pixels through the real mask/weight path, not only raw handles`, () => {
  const { result } = map({ [key]: 100 });
  const before = bodyDisplacement(DEFAULT_BODY, size, size);
  let peak = 0;
  for (let i = 0; i < result.data.length; i++) peak = Math.max(peak, Math.abs(result.data[i] - before.data[i]) * size);
  assert.ok(peak > 0.05, `${key} peak=${peak}`);
  for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) {
    const i = (y * size + x) * 2;
    assert.equal(result.data[i], before.data[i]); assert.equal(result.data[i + 1], before.data[i + 1]);
  }
});

test("R11 and all earlier face keys together stay above the Jacobian floor", () => {
  const { result } = map(Object.fromEntries(FACE_KEYS.map((key) => [key, 100])));
  const at = (x: number, y: number, k: number) => result.data[(y * size + x) * 2 + k];
  let min = Infinity;
  for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
    const a = (at(x + 1, y, 0) - at(x - 1, y, 0)) * size / 2, b = (at(x, y + 1, 0) - at(x, y - 1, 0)) * size / 2;
    const c = (at(x + 1, y, 1) - at(x - 1, y, 1)) * size / 2, d = (at(x, y + 1, 1) - at(x, y - 1, 1)) * size / 2;
    min = Math.min(min, a * d - b * c);
  }
  assert.ok(min > 0.2, `Jacobian=${min}`);
});

test("neck changes the visible segmentation contour in both directions", () => {
  const d = detectionWithNeck(), fw = Math.abs(realLandmarks[454].x - realLandmarks[234].x);
  const cx = (realLandmarks[454].x + realLandmarks[234].x) / 2;
  const y = realLandmarks[152].y + fw * d.original.width / d.original.height * 0.32;
  const p = { x: cx + fw * 0.5, y, z: 0 };
  for (const value of [-100, 100]) {
    const result = bodyDisplacement(DEFAULT_BODY, 512, 512);
    applyFaceWarp(result.data, 512, 512, normalizeFace({ values: { neckLeft: value } }), d);
    const moved = forwardLandmark(p, result);
    assert.ok((moved.x - p.x) * Math.sign(value) > fw * 0.005, "outline must move, not only skin texture");
  }
});

test("R11 does not move another detected face inside a head handle", () => {
  const d = detectionWithNeck();
  const other = realLandmarks.map((p) => ({ ...p, x: p.x + 0.17, y: p.y - 0.05 }));
  d.faces = [realLandmarks, other];
  const result = bodyDisplacement(DEFAULT_BODY, 512, 512);
  applyFaceWarp(result.data, 512, 512, normalizeFace({ values: { headZoom: 100, cheekPlump: 100 } }), d);
  for (const index of [1, 33, 263, 61, 291]) {
    const p = other[index], moved = forwardLandmark(p, result);
    assert.ok(Math.hypot(moved.x - p.x, moved.y - p.y) < 1e-5);
  }
});

test("head size moves the outer hair contour in both directions", () => {
  const d = detectionWithNeck(), mask = d.segmentation;
  assert.ok(mask);
  const fw = Math.abs(realLandmarks[454].x - realLandmarks[234].x);
  const row = Math.floor((realLandmarks[10].y + fw * 0.1) * mask.height);
  const xs = Array.from({ length: mask.width }, (_, x) => x).filter((x) => Math.max(mask.classes[1][row * mask.width + x], mask.classes[3][row * mask.width + x]) > 0.5);
  assert.ok(xs.length > 2);
  const a = { x: xs[0] / mask.width, y: (row + 0.5) / mask.height, z: 0 };
  const b = { x: (xs[xs.length - 1] + 1) / mask.width, y: a.y, z: 0 };
  for (const value of [-100, 100]) {
    const result = bodyDisplacement(DEFAULT_BODY, 512, 512);
    applyFaceWarp(result.data, 512, 512, normalizeFace({ values: { headZoom: value } }), d);
    const movedA = forwardLandmark(a, result), movedB = forwardLandmark(b, result);
    assert.ok(((movedB.x - movedA.x) - (b.x - a.x)) * Math.sign(value) > fw * 0.01);
  }
});

test("detected hands stay fixed while unoccluded head areas resize", () => {
  const d = detectionWithNeck(); assert.ok(d.poses);
  const pose = d.poses[0], cheek = realLandmarks[205];
  pose[15] = { ...cheek, visibility: 1 };
  pose[17] = { ...cheek, x: cheek.x + 0.025, y: cheek.y - 0.025, visibility: 1 };
  const result = bodyDisplacement(DEFAULT_BODY, 512, 512);
  applyFaceWarp(result.data, 512, 512, normalizeFace({ values: { headZoom: 100 } }), d);
  const hand = { x: (pose[15].x + pose[17].x) / 2, y: (pose[15].y + pose[17].y) / 2, z: 0 };
  const moved = forwardLandmark(hand, result);
  assert.ok(Math.hypot(moved.x - hand.x, moved.y - hand.y) < 1e-5);
  const forehead = realLandmarks[10], movedTop = forwardLandmark(forehead, result);
  assert.ok(Math.hypot(movedTop.x - forehead.x, movedTop.y - forehead.y) > 1e-4);
});
