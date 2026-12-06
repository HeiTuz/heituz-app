import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { normalizeBody } from "../ui/src/lib/retouch/recipe.ts";
import { applyTorsoLength, torsoShift } from "../ui/src/lib/retouch/torsoLength.ts";

function point(x: number, y: number, visibility = 1): Landmark {
  return { x, y, z: 0, visibility };
}

function detection(): DetectionResult {
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.5, 0));
  pose[11] = point(0.6, 0.28);
  pose[12] = point(0.4, 0.28);
  pose[23] = point(0.56, 0.47);
  pose[24] = point(0.44, 0.47);
  return {
    imageId: "torso",
    original: { width: 800, height: 1200 },
    input: { width: 800, height: 1200 },
    kinds: ["pose"],
    faces: [],
    poses: [pose],
    segmentation: null,
  };
}

const BODY = { ...DEFAULT_BODY, neck: 0.24, waist: 0.45, feet: 0.9 };

function sourceY(map: { data: Float32Array; width: number; height: number }, x: number, y: number): number {
  const px = Math.min(map.width - 1, Math.floor(x * map.width));
  const py = Math.min(map.height - 1, Math.floor(y * map.height));
  return map.data[(py * map.width + px) * 2 + 1];
}

it("moves the head and shoulders rigidly and leaves everything below the waist", () => {
  const map = bodyDisplacement(BODY, 128, 256);
  const before = map.data.slice();
  applyTorsoLength(map, { ...BODY, torso: 1 }, detection());
  const amount = 0.06 * (0.45 - 0.28);
  assert.ok(Math.abs(sourceY(map, 0.5, 0.2) - sourceY({ ...map, data: before }, 0.5, 0.2) - amount) < 1e-4, "head row");
  for (let row = Math.ceil(0.45 * map.height); row < map.height; row += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const offset = (row * map.width + x) * 2 + 1;
      assert.equal(map.data[offset], before[offset], "moved below the waist at " + x + "," + row);
    }
  }
});

it("keeps the background beside the body column", () => {
  const map = bodyDisplacement(BODY, 128, 256);
  const before = { ...map, data: map.data.slice() };
  applyTorsoLength(map, { ...BODY, torso: -1 }, detection());
  assert.equal(sourceY(map, 0.05, 0.2), sourceY(before, 0.05, 0.2));
  assert.ok(sourceY(map, 0.5, 0.2) < sourceY(before, 0.5, 0.2));
});

it("never folds a column at either end of the slider", () => {
  for (const torso of [-1, 1]) {
    const map = bodyDisplacement(BODY, 64, 512);
    applyTorsoLength(map, { ...BODY, torso }, detection());
    for (let x = 0; x < map.width; x += 1) {
      for (let row = 1; row < map.height; row += 1) {
        assert.ok(map.data[(row * map.width + x) * 2 + 1] > map.data[((row - 1) * map.width + x) * 2 + 1], "fold at " + x + "," + row);
      }
    }
  }
});

it("falls back to the neck boundary across the full width without shoulders", () => {
  assert.equal(torsoShift(0.5, 0.24, 0.45, 0.01), 0);
  const map = bodyDisplacement(BODY, 32, 64);
  const before = { ...map, data: map.data.slice() };
  applyTorsoLength(map, { ...BODY, torso: 1 }, null);
  assert.ok(sourceY(map, 0.02, 0.15) > sourceY(before, 0.02, 0.15));
});

it("torsoVersion 1 widens the column beside the head and narrows it along the waist ramp; saved recipes keep one column", () => {
  const shift = (patch: Partial<typeof BODY>) => {
    const map = bodyDisplacement(BODY, 256, 512);
    const before = { ...map, data: map.data.slice() };
    applyTorsoLength(map, { ...BODY, torso: 1, ...patch }, detection());
    return (x: number, y: number) => sourceY(map, x, y) - sourceY(before, x, y);
  };
  const v1 = shift({});
  const legacy = shift({ torsoVersion: undefined });
  const ramp = 0.28 + (0.45 - 0.28) * 0.5;
  assert.ok(Math.abs(v1(0.5, 0.2) - legacy(0.5, 0.2)) < 1e-6, "the axis moves the same");
  assert.ok(v1(0.66, 0.2) > legacy(0.66, 0.2) + 0.2 * legacy(0.5, 0.2), "wider beside the head");
  assert.ok(v1(0.65, ramp) < legacy(0.65, ramp) - 0.2 * legacy(0.5, ramp), "narrower along the waist ramp");
  assert.equal(normalizeBody({ torso: 1 }).torsoVersion, undefined);
  assert.equal(normalizeBody({ torso: 1, torsoVersion: 1 }).torsoVersion, 1);
  assert.equal(DEFAULT_BODY.torsoVersion, 1);
});
