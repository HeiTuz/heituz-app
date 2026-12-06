import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

const SIZE = 256;

it("keeps distant background fixed at both resize endpoints while moving hair above the forehead", () => {
  const detection = realDetection();
  const mask = detection.segmentation;
  assert.ok(mask);
  const top = realLandmarks[10], chin = realLandmarks[152];
  const hairX = Math.floor(top.x * SIZE);
  const hairY = Math.floor((top.y - (chin.y - top.y) * 0.1) * SIZE);
  const background: number[] = [];
  for (let y = 24; y < SIZE - 24; y++) for (let x = 24; x < SIZE - 24; x++) {
    let outside = true;
    for (let dy = -24; dy <= 24 && outside; dy++) for (let dx = -24; dx <= 24; dx++) {
      if (mask.classes[0][(y + dy) * SIZE + x + dx] < 0.999) { outside = false; break; }
    }
    if (outside) background.push((y * SIZE + x) * 2);
  }
  assert.ok(background.length > 1000);
  for (const key of ["faceSize", "headZoom"] as const) for (const value of [-100, 100]) {
    const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
    const before = map.data.slice();
    applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, key, value), detection);
    let worst = 0;
    for (const offset of background) {
      worst = Math.max(worst, Math.hypot(map.data[offset] - before[offset], map.data[offset + 1] - before[offset + 1]));
    }
    assert.equal(worst, 0, `${key} ${value}: distant background displacement`);
    const offset = (hairY * SIZE + hairX) * 2;
    const hairShift = Math.hypot(map.data[offset] - before[offset], map.data[offset + 1] - before[offset + 1]) * SIZE;
    assert.ok(hairShift > 0.5, `${key} ${value}: hair moved ${hairShift} cells`);
  }
});

it("a default recipe resizes the head over a wide area without reading past the photo", () => {
  const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
  applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, "headZoom", -100), realDetection());
  let moved = 0;
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
    const sx = map.data[(y * SIZE + x) * 2], sy = map.data[(y * SIZE + x) * 2 + 1];
    assert.ok(sx > 0 && sx < 1 && sy > 0 && sy < 1, `clamped at ${x},${y}`);
    if (Math.hypot(sx - (x + 0.5) / SIZE, sy - (y + 0.5) / SIZE) > 0.5 / SIZE) moved += 1;
  }
  assert.ok(moved > SIZE * SIZE * 0.2, `moved ${moved}`);
});
