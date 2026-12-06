import assert from "node:assert/strict";
import { it } from "node:test";
import { eyeRing1021260c8 } from "../ui/src/lib/retouch/referenceEyeSpline.ts";
import {
  EYE_SHIFT_1021264D4,
  eyeShift1021264d4Ring1,
  eyeShift1021264d4Ring4,
  type EyeShift1021264d4Points,
} from "../ui/src/lib/retouch/referenceEyeShift1021264d4.ts";

const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex]).buffer)[0];
const bits = (value: number): number => new Uint32Array(new Float32Array([value]).buffer)[0];
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 1e-5, `${a} != ${b}`);

const mesh: EyeShift1021264d4Points = {
  A: { x: 10, y: 1 },
  B: { x: 20, y: 2 },
  C: { x: 30, y: 3 },
  D: { x: 40, y: 4 },
  E: { x: 50, y: 5 },
  F: { x: 60, y: 6 },
  G: { x: 70, y: 7 },
  H: { x: 80, y: 8 },
  I: { x: 90, y: 9 },
  J: { x: 100, y: 10 },
};

it("matches ring 1 and ring 4 at s=+1", () => {
  const s = 1;
  const opposite = -s;
  const k6 = f32(0x40c0000d);
  const km44 = f32(0xc233fff3);
  const [ring1] = eyeShift1021264d4Ring1(mesh, 0);
  const [ring4] = eyeShift1021264d4Ring4(mesh, 0);
  close(ring1[0].x, mesh.A.x - s * k6);
  close(ring1[0].y, mesh.A.y);
  close(ring4[2].x, mesh.C.x);
  close(ring4[2].y, mesh.C.y + km44);
  const [first, second] = eyeShift1021264d4Ring1(mesh, 0);
  assert.equal(eyeRing1021260c8(first, second).length, 24);
  assert.equal(opposite, -1);
});

it("keeps the f32 bits of the shift constants", () => {
  assert.equal(bits(EYE_SHIFT_1021264D4.k6), 0x40c0000d);
  assert.equal(bits(EYE_SHIFT_1021264D4.k5), 0x40a00002);
  assert.equal(bits(EYE_SHIFT_1021264D4.km5), 0xc0a00002);
  assert.equal(bits(EYE_SHIFT_1021264D4.k45), 0x408ffff8);
  assert.equal(bits(EYE_SHIFT_1021264D4.km45), 0xc08ffff8);
  assert.equal(bits(EYE_SHIFT_1021264D4.k22), 0x41b40008);
  assert.equal(EYE_SHIFT_1021264D4.m15, -15);
  assert.equal(EYE_SHIFT_1021264D4.p15, 15);
  assert.equal(bits(EYE_SHIFT_1021264D4.k36), 0x42100008);
  assert.equal(bits(EYE_SHIFT_1021264D4.km30), 0xc1f00001);
  assert.equal(bits(EYE_SHIFT_1021264D4.k30), 0x41f00001);
  assert.equal(bits(EYE_SHIFT_1021264D4.km27), 0xc1d7fff2);
  assert.equal(bits(EYE_SHIFT_1021264D4.k27), 0x41d7fff2);
  assert.equal(bits(EYE_SHIFT_1021264D4.k60), 0x4270000d);
  assert.equal(bits(EYE_SHIFT_1021264D4.kNeg), 0xc2480000);
  assert.equal(bits(EYE_SHIFT_1021264D4.k50), 0x42480000);
  assert.equal(EYE_SHIFT_1021264D4.kNeg, -50);
  assert.equal(EYE_SHIFT_1021264D4.k50, 50);
  assert.equal(bits(EYE_SHIFT_1021264D4.km44), 0xc233fff3);
  assert.equal(bits(EYE_SHIFT_1021264D4.k44), 0x4233fff3);
});
