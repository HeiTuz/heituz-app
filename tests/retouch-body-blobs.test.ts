import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY, type BodyAdjustment } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyBodyBlobs, BODY_BLOB_KEYS, BODY_BLOB_MIN, bodyBlobsActive } from "../ui/src/lib/retouch/bodyBlobs.ts";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { REFERENCE_BODY_BLOBS } from "../ui/src/lib/retouch/referenceBodyBlobs.ts";
import { DEFAULT_RECIPE, isRecipeNeutral, normalizeBody } from "../ui/src/lib/retouch/recipe.ts";

function point(x: number, y: number, visibility = 1): Landmark {
  return { x, y, z: 0, visibility };
}

/** A symmetric standing pose on a 1216x1824 frame, close to the reference reference photo. */
function detection(): DetectionResult {
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.5, 0));
  pose[0] = point(0.5, 0.19);
  const pair = (right: number, left: number, dx: number, y: number) => { pose[right] = point(0.5 - dx, y); pose[left] = point(0.5 + dx, y); };
  pair(12, 11, 0.1, 0.278);
  pair(14, 13, 0.105, 0.398);
  pair(16, 15, 0.137, 0.505);
  pair(24, 23, 0.065, 0.47);
  pair(26, 25, 0.06, 0.657);
  pair(28, 27, 0.06, 0.814);
  return { imageId: "blobs", original: { width: 1216, height: 1824 }, input: { width: 1216, height: 1824 },
    kinds: ["pose"], faces: [], poses: [pose], segmentation: null };
}

const SIZE = { width: 152, height: 228 };

function render(patch: Partial<BodyAdjustment>, result: DetectionResult | null = detection()) {
  const map = bodyDisplacement(DEFAULT_BODY, SIZE.width, SIZE.height);
  applyBodyBlobs(map, { ...DEFAULT_BODY, ...patch }, result);
  return map;
}

function minJacobian(map: ReturnType<typeof render>): number {
  let min = Infinity;
  const { data, width, height } = map;
  for (let y = 0; y < height - 1; y += 1) for (let x = 0; x < width - 1; x += 1) {
    const i = (y * width + x) * 2;
    const a = (data[i + 2] - data[i]) * width, b = (data[i + width * 2] - data[i]) * height;
    const c = (data[i + 3] - data[i + 1]) * width, d = (data[i + width * 2 + 1] - data[i + 1]) * height;
    min = Math.min(min, a * d - b * c);
  }
  return min;
}

it("leaves the map alone at zero, for older recipes and without a pose", () => {
  const neutral = bodyDisplacement(DEFAULT_BODY, SIZE.width, SIZE.height).data;
  assert.deepEqual(render({}).data, neutral);
  assert.deepEqual(render({ shoulder: 1 }, null).data, neutral);
  const legacy = normalizeBody({ torso: 0.1 });
  for (const key of BODY_BLOB_KEYS) assert.equal(legacy[key], 0, key);
  assert.equal(bodyBlobsActive(legacy), false);
  assert.equal(legacy.legWidthVersion, undefined, "older recipes keep the older thigh and shank squeeze");
  assert.equal(bodyBlobsActive({ ...legacy, thigh: 0.5 }), false);
  assert.equal(bodyBlobsActive({ ...DEFAULT_BODY, thigh: 0.5 }), true);
  assert.deepEqual(normalizeBody(JSON.parse(JSON.stringify({ ...DEFAULT_BODY, thigh: 0.5 }))), { ...DEFAULT_BODY, thigh: 0.5 });
});

it("clamps unipolar keys at zero and counts any key as an edit", () => {
  assert.equal(normalizeBody({ shoulder: -0.5 }).shoulder, 0);
  assert.equal(normalizeBody({ chest: -0.5 }).chest, -0.5);
  assert.equal(normalizeBody({ arm: 4 }).arm, 1);
  for (const key of BODY_BLOB_KEYS) {
    assert.equal(isRecipeNeutral({ ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, [key]: 0.4 } }), false, key);
  }
});

it("has a fit for every end a key can reach", () => {
  for (const key of BODY_BLOB_KEYS) {
    assert.ok(REFERENCE_BODY_BLOBS[key].positive?.length, key + " +");
    if (BODY_BLOB_MIN[key] < 0) assert.ok(REFERENCE_BODY_BLOBS[key].negative?.length, key + " -");
  }
});

it("moves only around its joints (the feet only for the shank), mirrored on both sides, and never folds", () => {
  for (const key of BODY_BLOB_KEYS) {
    for (const value of BODY_BLOB_MIN[key] < 0 ? [-1, 1] : [1]) {
      const map = render({ [key]: value });
      const neutral = bodyDisplacement(DEFAULT_BODY, SIZE.width, SIZE.height).data;
      let moved = 0;
      for (let y = 0; y < SIZE.height; y += 1) for (let x = 0; x < SIZE.width; x += 1) {
        const i = (y * SIZE.width + x) * 2;
        const dx = (map.data[i] - neutral[i]) * 1216, dy = (map.data[i + 1] - neutral[i + 1]) * 1824;
        if (Math.hypot(dx, dy) > 0.5) moved += 1;
        if (y > SIZE.height * 0.8 && key !== "shank") assert.ok(Math.hypot(dx, dy) < 0.5, `${key} ${value} moves the feet`);
        const j = (y * SIZE.width + (SIZE.width - 1 - x)) * 2;
        const mx = (map.data[j] - neutral[j]) * 1216, my = (map.data[j + 1] - neutral[j + 1]) * 1824;
        assert.ok(Math.abs(dx + mx) < 0.3 && Math.abs(dy - my) < 0.3, `${key} ${value} is not mirrored at ${x},${y}`);
      }
      assert.ok(moved > 0, `${key} ${value} moves nothing`);
      const jacobian = minJacobian(map);
      assert.ok(jacobian > 0.3, `${key} ${value}: min Jacobian ${jacobian.toFixed(3)}`);
    }
  }
});

it("skips a blob whose joint is not visible", () => {
  const blind = detection();
  for (const index of [13, 14, 15, 16]) blind.poses![0][index] = { ...blind.poses![0][index], visibility: 0 };
  assert.deepEqual(render({ arm: 1 }, blind).data, bodyDisplacement(DEFAULT_BODY, SIZE.width, SIZE.height).data);
});
