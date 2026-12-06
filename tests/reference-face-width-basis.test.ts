import assert from "node:assert/strict";
import { it } from "node:test";
import { EXPANDED_TO_RAW, FACE_WIDTH_WINDOWS, faceWidthPointCount } from "../ui/src/lib/retouch/referenceRanges.ts";
import { faceWidthBasis, resampleLagrange } from "../ui/src/lib/retouch/referenceFaceWidth.ts";

const curve = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
  { x: 2, y: 0 },
] as const;

function rawMesh(): Array<{ x: number; y: number } | undefined> {
  const raw: Array<{ x: number; y: number } | undefined> = [];
  for (const [expanded, index] of Object.entries(EXPANDED_TO_RAW)) {
    const n = Number(expanded);
    raw[index] = { x: n, y: n / 10 };
  }
  raw[109] = { x: 0, y: 0 };
  raw[114] = { x: 1, y: 2 };
  raw[119] = { x: 3, y: 0 };
  return raw;
}

it("resample keeps both ends and does not mutate the inputs", () => {
  const input = curve.map((point) => ({ ...point }));
  const samples = resampleLagrange(input, 8);
  assert.equal(samples.length, 8);
  assert.deepEqual(input, curve.map((point) => ({ ...point })));
  assert.ok(Math.abs(samples[0].x - 0) < 1e-5 && Math.abs(samples[0].y - 0) < 1e-5);
  assert.ok(Math.abs(samples[7].x - 2) < 1e-5 && Math.abs(samples[7].y - 0) < 1e-5);
  assert.ok(Math.abs(samples[4].x - 8 / 7) < 1e-5);
  assert.ok(Math.abs(samples[4].y - 48 / 49) < 1e-4);
});

it("rotates a vertical chord back onto the original axis", () => {
  const samples = resampleLagrange([{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }], 8);
  assert.ok(Math.abs(samples[4].x) < 1e-5);
  assert.ok(Math.abs(samples[4].y - 8 / 7) < 1e-5);
});

it("builds 27 face-width points from raw indices and the four resample windows", () => {
  const raw = rawMesh();
  const before = JSON.stringify(raw);
  const points = faceWidthBasis(raw);
  assert.equal(before, JSON.stringify(raw));
  assert.equal(points.length, faceWidthPointCount());
  assert.equal(points.length, 27);
  assert.deepEqual(points[0], { x: 165, y: 16.5 });
  assert.deepEqual(points[1], { x: 168, y: 16.8 });
  assert.deepEqual(points[2], { x: 170, y: 17 });
  assert.deepEqual(points[24], { x: 148, y: 14.8 });
  assert.deepEqual(points[25], { x: 150, y: 15 });
  assert.deepEqual(points[26], { x: 153, y: 15.3 });
  let cursor = 3;
  for (const window of FACE_WIDTH_WINDOWS) {
    const samples = resampleLagrange(window.inputs.map((expanded) => {
      const point = raw[EXPANDED_TO_RAW[expanded]];
      if (!point) throw new Error("missing");
      return point;
    }), 8);
    for (const slot of window.slots) {
      assert.deepEqual(points[cursor], samples[slot]);
      cursor += 1;
    }
  }
  assert.equal(cursor, 24);
  const firstWindow = resampleLagrange([
    raw[109]!,
    raw[114]!,
    raw[119]!,
  ], 8);
  assert.deepEqual(points[3], firstWindow[1]);
  assert.notDeepEqual(points[3], firstWindow[0]);
  assert.notDeepEqual(points[7], firstWindow[7]);
});

it("does not read a MediaPipe stand-in when the raw point is absent", () => {
  const raw: Array<{ x: number; y: number } | undefined> = [];
  raw[127] = { x: 1, y: 1 };
  raw[356] = { x: 2, y: 2 };
  assert.throws(() => faceWidthBasis(raw), /face width raw point missing/);
  assert.throws(() => resampleLagrange([{ x: 0, y: 0 }], 8), /at least 2 points/);
});
