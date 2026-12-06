import assert from "node:assert/strict";
import { it } from "node:test";
import { eyeDegree10226341c } from "../ui/src/lib/retouch/referenceEyeDegree10226341c.ts";

const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex]).buffer)[0];
const f32mul = (left: number, right: number): number => Math.fround(left * right);

function threeF32(head: number, field88: number, fieldTail: number): number {
  return f32mul(f32mul(f32mul(head, field88), fieldTail), f32(0x3e4ccccd));
}

it("matches three f32 multiplies and moves the first point by that k", () => {
  const field88 = f32(0x3e800000);
  const field9c = f32(0x3f800000);
  const fieldA0 = f32(0x3f800000);
  const points = [
    { x: 10, y: 0 },
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ];
  const result = eyeDegree10226341c({
    s8: 1,
    s9: 1,
    field88,
    field9c,
    fieldA0,
    points,
    center0: { x: 0, y: 0 },
    center1: { x: 0, y: 0 },
    startIndex: 2,
    count: 1,
  });
  const expected = threeF32(1, field88, field9c);
  assert.ok(Math.abs(result.k0 - expected) <= 1e-6, `${result.k0} != ${expected}`);
  assert.equal(result.points[0].x, 10 + 10 * result.k0);
  assert.equal(result.points[0].y, 0);
  assert.deepEqual(points[0], { x: 10, y: 0 });
});

it("skips startIndex and changes only count points on the second row", () => {
  const field88 = f32(0x3e800000);
  const field9c = f32(0x3f800000);
  const fieldA0 = f32(0x40000000);
  const startIndex = 4;
  const count = 2;
  const points = [
    { x: 10, y: 0 },
    { x: 1, y: 2 },
    { x: 3, y: 4 },
    { x: 5, y: 6 },
    { x: 8, y: 1 },
    { x: 9, y: 2 },
    { x: 4, y: 7 },
  ];
  const result = eyeDegree10226341c({
    s8: 1,
    s9: 3,
    field88,
    field9c,
    fieldA0,
    points,
    center0: { x: 0, y: 0 },
    center1: { x: 1, y: 1 },
    startIndex,
    count,
  });
  assert.equal(result.points.length, points.length);
  assert.ok(result.points.length > count);
  assert.ok(Math.abs(result.k1 - threeF32(3, field88, fieldA0)) <= 1e-6);
  assert.deepEqual(result.points[2], points[2]);
  assert.deepEqual(result.points[3], points[3]);
  assert.deepEqual(result.points[6], points[6]);
  assert.equal(result.points[4].x, points[4].x + (points[4].x - 1) * result.k1);
  assert.equal(result.points[4].y, points[4].y + (points[4].y - 1) * result.k1);
  assert.equal(result.points[5].x, points[5].x + (points[5].x - 1) * result.k1);
  assert.notDeepEqual(result.points[4], points[4]);
  assert.notDeepEqual(result.points[0], points[0]);
  assert.notDeepEqual(result.points[1], points[1]);
});
