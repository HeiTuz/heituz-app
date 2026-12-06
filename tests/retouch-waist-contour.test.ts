import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyWaistContour, waistContourAvailable } from "../ui/src/lib/retouch/waistContour.ts";
import { SEGMENT_CLASSES, type DetectionResult, type Landmark } from "../ui/src/lib/retouch/detectTypes.ts";

function fixture(): DetectionResult {
  const point = (x: number, y: number): Landmark => ({ x, y, z: 0, visibility: 1 });
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.7));
  pose[11] = point(0.7, 0.25); pose[12] = point(0.3, 0.25);
  pose[23] = point(0.62, 0.55); pose[24] = point(0.38, 0.55);
  const size = 128, classes = SEGMENT_CLASSES.map(() => new Float32Array(size * size));
  classes[0].fill(1);
  for (let y = 32; y < 75; y++) for (let x = 45; x < 83; x++) {
    classes[4][y * size + x] = 1; classes[0][y * size + x] = 0;
  }
  return { imageId: "waist", original: { width: 1024, height: 1536 }, input: { width: 1024, height: 1536 },
    kinds: ["face", "pose", "segmentation"], poses: [pose], faces: [], segmentation: { width: size, height: size, classes } };
}

function at(map: ReturnType<typeof bodyDisplacement>, x: number, y: number): number {
  return (Math.floor(y * map.height) * map.width + Math.floor(x * map.width)) * 2;
}

it("expands positive waist amounts and narrows negative ones without moving head or hips", () => {
  const result = fixture();
  assert.equal(waistContourAvailable(result), true);
  const plus = bodyDisplacement(DEFAULT_BODY, 160, 240), zero = plus.data.slice();
  applyWaistContour(plus, 0.5, 0.5, result);
  const l = at(plus, 0.355, 0.436), r = at(plus, 0.645, 0.436);
  assert.ok(plus.data[l] > zero[l] + 0.008);
  assert.ok(plus.data[r] < zero[r] - 0.008);
  const minus = bodyDisplacement(DEFAULT_BODY, 160, 240);
  applyWaistContour(minus, -0.5, -0.5, result);
  assert.ok(minus.data[l] < zero[l] - 0.008);
  assert.ok(minus.data[r] > zero[r] + 0.008);
  for (const [x, y] of [[0.5, 0.16], [0.62, 0.55], [0.38, 0.55], [0.25, 0.7], [0.8, 0.7], [0.1, 0.44]]) {
    assert.equal(plus.data[at(plus, x, y)], zero[at(plus, x, y)]);
  }
});

it("keeps the unedited photo half byte-identical at both extremes", () => {
  for (const side of ["left", "right"]) for (const value of [-1, 1]) {
    const map = bodyDisplacement(DEFAULT_BODY, 96, 144), original = map.data.slice();
    applyWaistContour(map, side === "left" ? value : 0, side === "right" ? value : 0, fixture());
    for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
      const i = (y * map.width + x) * 2;
      if (side === "left" ? x >= map.width / 2 : x < map.width / 2) assert.equal(map.data[i], original[i]);
      assert.equal(map.data[i + 1], original[i + 1]);
    }
  }
});

it("keeps the map monotonic with a Jacobian margin at signed extremes", () => {
  for (const version of [undefined, 1] as const) for (const left of [-1, 0, 1]) for (const right of [-1, 0, 1]) {
    const map = bodyDisplacement(DEFAULT_BODY, 128, 192);
    applyWaistContour(map, left, right, fixture(), version);
    for (let y = 0; y < map.height; y++) for (let x = 1; x < map.width; x++) {
      const i = (y * map.width + x) * 2;
      assert.ok((map.data[i] - map.data[i - 2]) * map.width > 0.3);
    }
  }
});

it("does not mutate the map for neutral, unavailable, malformed or ambiguous detections", () => {
  const result = fixture();
  const invalid: (DetectionResult | null)[] = [null, { ...result, poses: [] }, { ...result, segmentation: null },
    { ...result, poses: [result.poses![0], result.poses![0]] }, { ...result, faces: [[], []] },
    { ...result, segmentation: { width: 128, height: 128, classes: [new Float32Array(3)] } }];
  const occluded = fixture(); occluded.poses![0][11].visibility = 0.1; invalid.push(occluded);
  const outside = fixture(); outside.poses![0][23].y = 1.2; invalid.push(outside);
  const missing = fixture(); missing.segmentation!.classes[4].fill(0); invalid.push(missing);
  const map = bodyDisplacement(DEFAULT_BODY, 48, 72), before = map.data.slice();
  applyWaistContour(map, 0, 0, result);
  applyWaistContour(map, NaN, Infinity, result);
  for (const value of invalid) {
    assert.equal(waistContourAvailable(value), false);
    applyWaistContour(map, 1, -1, value);
  }
  assert.deepEqual(map.data, before);
});

it("does not fold when the detected body axis lies close to one contour", () => {
  const result = fixture(), masks = result.segmentation!;
  masks.classes[4].fill(0);
  for (let y = 32; y < 75; y++) for (let x = 63; x < 100; x++) masks.classes[4][y * 128 + x] = 1;
  assert.equal(waistContourAvailable(result), true);
  for (const version of [undefined, 1] as const) for (const value of [-1, 1]) {
    const map = bodyDisplacement(DEFAULT_BODY, 512, 512);
    applyWaistContour(map, value, value, result, version);
    for (let y = 0; y < map.height; y++) for (let x = 1; x < map.width; x++) {
      const i = (y * map.width + x) * 2;
      assert.ok((map.data[i] - map.data[i - 2]) * map.width > 0.3);
    }
  }
});

it("keeps an uncropped waist near the image edge monotonic without clamped strips", () => {
  const result = fixture(), mask = result.segmentation!, pose = result.poses![0];
  pose[11].x = 0.34; pose[12].x = 0.04; pose[23].x = 0.26; pose[24].x = 0.06;
  mask.classes[4].fill(0);
  for (let y = 32; y < 75; y++) for (let x = 1; x < 41; x++) mask.classes[4][y * 128 + x] = 1;
  assert.equal(waistContourAvailable(result), true);
  for (const version of [undefined, 1] as const) {
    const map = bodyDisplacement(DEFAULT_BODY, 512, 192);
    applyWaistContour(map, -1, -1, result, version);
    for (let y = 0; y < map.height; y++) for (let x = 1; x < map.width; x++) {
      const i = (y * map.width + x) * 2;
      assert.ok((map.data[i] - map.data[i - 2]) * map.width > 0.3);
    }
  }
});

it("draws version 1 lower and shorter with the same edges", () => {
  const shift = (version: 1 | undefined, y: number) => {
    const map = bodyDisplacement(DEFAULT_BODY, 160, 240), zero = map.data.slice();
    applyWaistContour(map, -1, -1, fixture(), version);
    return map.data[at(map, 0.355, y)] - zero[at(map, 0.355, y)];
  };
  assert.ok(Math.abs(shift(1, 0.4)) < Math.abs(shift(undefined, 0.4)) * 0.8);
  assert.ok(Math.abs(shift(1, 0.47)) > Math.abs(shift(undefined, 0.47)) * 1.2);
  assert.ok(Math.abs(shift(1, 0.448)) > 0.004);
  for (const y of [0.3, 0.52]) assert.equal(shift(1, y), 0);
});

it("keeps the waist edges byte-identical when a segmentation notch shifts one mask row", () => {
  const carve = (start: number) => {
    const result = fixture(), mask = result.segmentation;
    assert.ok(mask);
    for (let y = start; y < start + 5; y++) {
      for (let x = 45; x < 48; x++) mask.classes[4][y * 128 + x] = 0;
      for (let x = 80; x < 83; x++) mask.classes[4][y * 128 + x] = 0;
    }
    return result;
  };
  const narrow = carve(51), shifted = carve(50);
  assert.equal(waistContourAvailable(narrow), true);
  assert.equal(waistContourAvailable(shifted), true);
  const mapA = bodyDisplacement(DEFAULT_BODY, 160, 240), mapB = bodyDisplacement(DEFAULT_BODY, 160, 240);
  applyWaistContour(mapA, 0.5, 0.5, narrow);
  applyWaistContour(mapB, 0.5, 0.5, shifted);
  assert.deepEqual(mapA.data, mapB.data);
});

it("stays available when pose jitter moves the center check row past the clothing band", () => {
  const result = fixture(), pose = result.poses?.[0], mask = result.segmentation;
  assert.ok(pose && mask);
  for (let y = 0; y < 128; y++) if (y < 53 || y >= 58) for (let x = 45; x < 83; x++) mask.classes[4][y * 128 + x] = 0;
  for (const point of [pose[11], pose[12], pose[23], pose[24]]) point.y += 0.03125;
  assert.equal(waistContourAvailable(result), true);
  const map = bodyDisplacement(DEFAULT_BODY, 160, 240), before = map.data.slice();
  applyWaistContour(map, 0.5, 0.5, result);
  assert.notDeepEqual(map.data, before);
  for (let y = 0; y < map.height; y++) for (let x = 1; x < map.width; x++) {
    const i = (y * map.width + x) * 2;
    assert.ok((map.data[i] - map.data[i - 2]) * map.width > 0.3);
  }
});
