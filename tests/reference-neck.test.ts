import assert from "node:assert/strict";
import { it } from "node:test";
import {
  neckWeight,
  neckRadii,
  neckDestination,
  readNeckInputs,
} from "../ui/src/lib/retouch/referenceNeck.ts";

const f32 = (v: number): number => new Float32Array([v])[0];
const CENTER = { x: 120, y: 240 };
const SET2_KEYS = [0xbb, 0xb8, 0xb5, 0xb1, 0xad, 0xaa, 0xa7];

const COEFFS: Record<number, number> = {
  [0x91c / 4]: f32(1.5),
  [0x920 / 4]: f32(1.37),
  [0x924 / 4]: f32(1.76),
  [0x928 / 4]: f32(2.52),
};

function makeRecord(words: Record<number, number>): Float32Array {
  const maxIndex = Math.max(0x930 / 4, ...Object.keys(words).map(Number));
  const record = new Float32Array(maxIndex + 1);
  for (const [index, value] of Object.entries(words)) record[Number(index)] = value;
  return record;
}

function fullWords(): Record<number, number> {
  const words: Record<number, number> = { ...COEFFS };
  for (let i = 0; i < 15; i++) {
    const xi = (0x618 + i * 8) / 4;
    words[xi] = 100 + i;
    words[xi + 1] = 200 + i;
  }
  for (const key of SET2_KEYS) {
    words[(key * 8 + 0x2b0) / 4] = key;
    words[(key * 8 + 0x2b0) / 4 + 1] = -key;
  }
  return words;
}

it("neckWeight follows the per-set formulas", () => {
  assert.equal(neckWeight(1, 0), (16 / 17) ** 2);
  assert.equal(neckWeight(1, 14), (14 * (-1 / 17) + 16 / 17) ** 2);
  assert.equal(neckWeight(2, 0), (1 / 17) ** 2);
  assert.equal(neckWeight(2, 6), (7 / 17) ** 2);
  assert.ok(neckWeight(1, 0) > 0 && neckWeight(2, 6) > 0);
});

it("neckRadii returns the three unmerged radii", () => {
  const args = { ear: 1.76, inner: 1.37, circle: 1.5, pointFactor: 2.52, halfLen: 40, len: 0.035, weight: 0.5, distance: 3 };
  const { r1, r2, r3 } = neckRadii(args);
  assert.equal(r1, args.ear * args.weight);
  assert.equal(r2, (args.inner * ((args.pointFactor - args.circle) * 0.75 * args.halfLen + args.ear * args.len)) / args.distance);
  assert.equal(r3, (args.inner * ((args.pointFactor - args.circle) * args.halfLen + args.ear * args.len)) / args.distance);
  assert.notEqual(r2, r3);
  assert.throws(() => neckRadii({ ...args, distance: 0 }), /distance is zero/);
});

it("neckDestination moves P by radius along P-C and throws at distance 0", () => {
  const P = { x: 4, y: 3 };
  const C = { x: 1, y: -1 };
  const dst = neckDestination(P, C, 2);
  const distance = Math.hypot(P.x - C.x, P.y - C.y);
  assert.equal(dst.x, P.x + ((P.x - C.x) / distance) * 2);
  assert.equal(dst.y, P.y + ((P.y - C.y) / distance) * 2);
  assert.throws(() => neckDestination(P, P, 1), /P equals C/);
});

it("set 1 reads exactly 15 points from 0x618 below 0x690", () => {
  const words = fullWords();
  for (let slot = 0x690 / 4; slot < 0x690 / 4 + 4; slot++) words[slot] = 777;
  const record = makeRecord(words);
  const inputs = readNeckInputs(record, 0, 40, 0.035, CENTER);
  assert.equal(inputs.set1.length, 15);
  for (let i = 0; i < 15; i++) {
    const xi = (0x618 + i * 8) / 4;
    assert.equal(inputs.set1[i].P.x, record[xi]);
    assert.equal(inputs.set1[i].P.y, record[xi + 1]);
  }
  assert.notEqual(inputs.set1[14].P.y, 777);
});

it("set 2 reads points at key*8+0x2b0 in key order", () => {
  const record = makeRecord(fullWords());
  const inputs = readNeckInputs(record, 0, 40, 0.035, CENTER);
  assert.equal(inputs.set2.length, 7);
  for (let i = 0; i < 7; i++) {
    assert.equal(inputs.set2[i].P.x, SET2_KEYS[i]);
    assert.equal(inputs.set2[i].P.y, -SET2_KEYS[i]);
  }
});

it("readNeckInputs throws when a read point equals C", () => {
  const words = fullWords();
  words[0x618 / 4] = CENTER.x;
  words[0x618 / 4 + 1] = CENTER.y;
  const record = makeRecord(words);
  assert.throws(() => readNeckInputs(record, 0, 40, 0.035, CENTER), /P equals C/);
});

it("per-point weight, three radii and destinations match the formulas with distance from C", () => {
  const record = makeRecord(fullWords());
  const halfLen = 40;
  const len = 0.035;
  const ear = f32(1.76);
  const inner = f32(1.37);
  const circle = f32(1.5);
  const pointFactor = record[(0x928 + 0 * 4) / 4];
  const inputs = readNeckInputs(record, 0, halfLen, len, CENTER);
  const check = (points: typeof inputs.set1, loop: number) => {
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const distance = Math.hypot(p.P.x - CENTER.x, p.P.y - CENTER.y);
      const weight = neckWeight(loop, i);
      assert.ok(p.weight > 0);
      assert.equal(p.weight, weight);
      assert.equal(p.r1, ear * weight);
      assert.equal(p.r2, (inner * ((pointFactor - circle) * 0.75 * halfLen + ear * len)) / distance);
      assert.equal(p.r3, (inner * ((pointFactor - circle) * halfLen + ear * len)) / distance);
      assert.equal(p.dst1.x, p.P.x + ((p.P.x - CENTER.x) / distance) * p.r1);
      assert.equal(p.dst1.y, p.P.y + ((p.P.y - CENTER.y) / distance) * p.r1);
      assert.equal(p.dst2.x, p.P.x + ((p.P.x - CENTER.x) / distance) * p.r2);
      assert.equal(p.dst2.y, p.P.y + ((p.P.y - CENTER.y) / distance) * p.r2);
      assert.equal(p.dst3.x, p.P.x + ((p.P.x - CENTER.x) / distance) * p.r3);
      assert.equal(p.dst3.y, p.P.y + ((p.P.y - CENTER.y) / distance) * p.r3);
      const originDistance = Math.hypot(p.P.x, p.P.y);
      assert.notEqual(p.r2, (inner * ((pointFactor - circle) * 0.75 * halfLen + ear * len)) / originDistance);
    }
  };
  check(inputs.set1, 1);
  check(inputs.set2, 2);
});

it("pointFactor is record[(0x928 + index*4)/4], compared to 2.52 with 1e-6 tolerance", () => {
  const words: Record<number, number> = { ...COEFFS, [(0x928 + 3 * 4) / 4]: f32(2.52) };
  const record = makeRecord(words);
  const inputs = readNeckInputs(record, 3, 40, 0.035, CENTER);
  assert.ok(Math.abs(inputs.pointFactor - 2.52) <= 1e-6);
  const shifted = makeRecord({ ...COEFFS, [(0x928 + 1 * 4) / 4]: f32(3.0) });
  assert.equal(readNeckInputs(shifted, 1, 40, 0.035, CENTER).pointFactor, f32(3.0));
});
