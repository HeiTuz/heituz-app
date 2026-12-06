import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { DEFAULT_RECIPE, isRecipeNeutral, normalizeBody } from "../ui/src/lib/retouch/recipe.ts";
import { applyTorsoLength } from "../ui/src/lib/retouch/torsoLength.ts";
import { composeWarp } from "../ui/src/lib/retouch/warpMap.ts";

function point(x: number, y: number, visibility = 1): Landmark {
  return { x, y, z: 0, visibility };
}

function detection(): DetectionResult {
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.5, 0));
  pose[0] = point(0.5, 0.19);
  pose[11] = point(0.6, 0.28);
  pose[12] = point(0.4, 0.28);
  pose[23] = point(0.56, 0.47);
  pose[24] = point(0.44, 0.47);
  return {
    imageId: "neck", original: { width: 800, height: 1200 }, input: { width: 800, height: 1200 },
    kinds: ["pose"], faces: [], poses: [pose], segmentation: null,
  };
}

const BODY = { ...DEFAULT_BODY, neck: 0.24, waist: 0.45, feet: 0.9 };

function sourceY(map: { data: Float32Array; width: number; height: number }, x: number, y: number): number {
  const px = Math.min(map.width - 1, Math.floor(x * map.width));
  const py = Math.min(map.height - 1, Math.floor(y * map.height));
  return map.data[(py * map.width + px) * 2 + 1];
}

function moved(patch: Partial<typeof BODY>, result: DetectionResult | null = detection()) {
  const map = bodyDisplacement(BODY, 128, 512);
  const before = { ...map, data: map.data.slice() };
  applyTorsoLength(map, { ...BODY, ...patch }, result);
  return (x: number, y: number) => sourceY(map, x, y) - sourceY(before, x, y);
}

it("moves the head rigidly for neck length, twice as far up as down, and only inside the head column", () => {
  const span = 0.45 - 0.28;
  const up = moved({ neckLength: 1 });
  const down = moved({ neckLength: -1 });
  assert.ok(Math.abs(up(0.5, 0.2) - 0.063 * span) < 1e-4, "head row at +1");
  assert.ok(Math.abs(down(0.5, 0.2) + 0.032 * span) < 1e-4, "head row at -1");
  assert.equal(up(0.5, 0.27), 0, "nothing below the lower neck");
  assert.equal(up(0.5, 0.35), 0, "the chest stays");
  assert.equal(up(0.5 + 0.1 * 1.25, 0.2), 0, "beside the head column");
});

it("neckLengthVersion 1 narrows the neck column below the nose and above the head; saved recipes keep the straight column", () => {
  const v1 = moved({ neckLength: 1 });
  const legacy = moved({ neckLength: 1, neckLengthVersion: undefined });
  const row = (t: number) => 0.19 + (0.28 - 0.19) * t;
  assert.ok(Math.abs(v1(0.5, row(0.2)) - legacy(0.5, row(0.2))) < 1e-6, "the head moves the same on the axis");
  assert.ok(v1(0.57, row(0.2)) > 0 && v1(0.57, row(0.2)) < 0.8 * legacy(0.57, row(0.2)), "narrower beside the neck");
  assert.ok(v1(0.58, row(-1)) < 0.8 * legacy(0.58, row(-1)), "narrower above the head");
  assert.equal(normalizeBody({ neckLength: 1 }).neckLengthVersion, undefined);
  assert.equal(normalizeBody({ neckLength: 1, neckLengthVersion: 1 }).neckLengthVersion, 1);
  assert.equal(DEFAULT_BODY.neckLengthVersion, 1);
});

it("keeps at least 0.2 local height in every column for all torso, neck and waist length ends of both versions", () => {
  const versions = [{}, { torsoVersion: undefined, neckLengthVersion: undefined }];
  for (const version of versions) for (const torso of [-1, 0, 1]) for (const neckLength of [-1, 0, 1]) for (const waistLength of [-1, 0, 1]) {
    const map = bodyDisplacement(BODY, 128, 512);
    applyTorsoLength(map, { ...BODY, ...version, torso, neckLength, waistLength }, detection());
    let lowest = Infinity;
    for (let x = 0; x < map.width; x += 1) {
      for (let row = 1; row < map.height; row += 1) {
        lowest = Math.min(lowest, (map.data[(row * map.width + x) * 2 + 1] - map.data[((row - 1) * map.width + x) * 2 + 1]) * map.height);
      }
    }
    assert.ok(lowest > 0.2, `fold ${lowest} for ${JSON.stringify({ version, torso, neckLength, waistLength })}`);
  }
});

it("moves the chest with the head for waist length and leaves the waist line", () => {
  const span = 0.45 - 0.28;
  const delta = moved({ waistLength: 1 });
  assert.ok(Math.abs(delta(0.5, 0.2) - 0.044 * span) < 1e-4, "head");
  assert.ok(Math.abs(delta(0.5, 0.28 + span * 0.3) - 0.044 * span) < 1e-4, "upper chest moves rigidly");
  assert.ok(delta(0.5, 0.28 + span * 0.6) > 0 && delta(0.5, 0.28 + span * 0.6) < 0.044 * span, "the ramp");
  assert.equal(delta(0.5, 0.28 + span * 0.85), 0, "below the ramp");
});

it("skips neck length without a visible nose and never folds a column", () => {
  const blind = detection();
  blind.poses![0][0] = point(0.5, 0.19, 0);
  assert.equal(moved({ neckLength: 1 }, blind)(0.5, 0.2), 0);
  for (const patch of [{ neckLength: 1 }, { neckLength: -1 }, { waistLength: 1 }, { waistLength: -1 }, { torso: 1, waistLength: 1, neckLength: 1 }]) {
    const map = bodyDisplacement(BODY, 64, 512);
    applyTorsoLength(map, { ...BODY, ...patch }, detection());
    for (let x = 0; x < map.width; x += 1) {
      for (let row = 1; row < map.height; row += 1) {
        assert.ok(map.data[(row * map.width + x) * 2 + 1] > map.data[((row - 1) * map.width + x) * 2 + 1], `fold at ${x},${row} for ${JSON.stringify(patch)}`);
      }
    }
  }
});

it("reads older recipes as zero, clamps the new fields and counts them as an edit", () => {
  const legacy = normalizeBody({ torso: 0.5 });
  assert.equal(legacy.neckLength, 0);
  assert.equal(legacy.waistLength, 0);
  assert.equal(normalizeBody({ neckLength: 3, waistLength: -2 }).neckLength, 1);
  assert.equal(normalizeBody({ neckLength: 3, waistLength: -2 }).waistLength, -1);
  assert.equal(isRecipeNeutral({ ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, neckLength: 0.3 } }), false);
  assert.equal(isRecipeNeutral({ ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, waistLength: -0.3 } }), false);
  assert.notEqual(composeWarp({ ...BODY, waistLength: 0.5 }, DEFAULT_RECIPE.face, detection()), null);
});

it("stretches from the thigh start to the bottom for height, keeps the size and the bottom edge, and lifts the rest rigidly", async () => {
  const { bodyMapping } = await import("../ui/src/lib/retouch/bodyWarp.ts");
  const base = bodyMapping(BODY);
  const tall = bodyMapping({ ...BODY, height: 1 });
  assert.ok(Math.abs(tall.heightScale - 1) < 1e-3, "same canvas height");
  assert.ok(Math.abs(tall.inverse[tall.inverse.length - 1] - 1) < 1e-3, "the bottom edge stays");
  const start = 0.45 + (0.9 - 0.45) * 0.122;
  const at = (inverse: Float32Array, y: number) => inverse[Math.round(y * (inverse.length - 1))];
  const lift = at(tall.inverse, 0.2) - at(base.inverse, 0.2);
  assert.ok(Math.abs(lift - 0.101 * (1 - start)) < 2e-3, "rows above the legs move up by the whole stretch: " + lift);
  assert.ok(Math.abs(at(tall.inverse, 0.3) - at(base.inverse, 0.3) - lift) < 1e-3, "rigidly");
  const slope = (at(tall.inverse, 0.9) - at(tall.inverse, 0.7)) / 0.2;
  assert.ok(Math.abs(slope - 1 / 1.101) < 2e-3, "legs stretch by 10.1%: " + slope);
  assert.equal(normalizeBody({ height: -0.4 }).height, 0);
  assert.equal(normalizeBody({ torso: 0.2 }).height, 0);
  assert.deepEqual(bodyMapping(normalizeBody({ torso: 0.2 })).inverse, bodyMapping({ ...normalizeBody({ torso: 0.2 }), height: undefined }).inverse);
});

it("places the torso shift by the source row, so it follows the lifted head under height", () => {
  const plain = bodyDisplacement(BODY, 64, 512);
  const lifted = bodyDisplacement({ ...BODY, height: 1 }, 64, 512);
  const before = { ...lifted, data: lifted.data.slice() };
  applyTorsoLength(plain, { ...BODY, torso: 1 }, detection());
  applyTorsoLength(lifted, { ...BODY, height: 1, torso: 1 }, detection());
  const amount = 0.06 * (0.45 - 0.28);
  const head = 0.2 - (sourceY(before, 0.5, 0.2) - 0.2);
  assert.ok(Math.abs(sourceY(lifted, 0.5, head) - sourceY(before, 0.5, head) - amount) < 1e-4, "head row keeps the full torso shift");
});
