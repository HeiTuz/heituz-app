import assert from "node:assert/strict";
import { test } from "node:test";
import { referenceWaistPairs } from "../ui/src/lib/retouch/referenceWaistPairs.ts";
import { vec2At } from "../ui/src/lib/retouch/referenceRanges.ts";

const TOL = 1e-6;

type Vec = { x: number; y: number };

function put(record: Float32Array, offset: number, x: number, y: number): void {
  record[offset / 4] = x;
  record[offset / 4 + 1] = y;
}

function mixed(record: Float32Array, primary: number, secondary: number): Vec {
  const p = vec2At(record, primary);
  const s = vec2At(record, secondary);
  return { x: p.x * 0.8 + s.x * 0.2, y: p.y * 0.8 + s.y * 0.2 };
}

function dist(a: Vec, b: Vec): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function moveOf(pair: { src: Vec; dst: Vec }): Vec {
  return { x: pair.dst.x - pair.src.x, y: pair.dst.y - pair.src.y };
}

test("waist pairs move chain B toward mid and chain A opposite by one unit", () => {
  const record = new Float32Array(0x100);
  put(record, 0x38, 96, 200);
  put(record, 0x40, 100, 204);
  put(record, 0x48, 104, 200);
  put(record, 0x50, 100, 196);
  put(record, 0x58, 404, 200);
  put(record, 0x60, 400, 196);
  put(record, 0x68, 404, 204);
  put(record, 0x70, 400, 200);

  const pairs = referenceWaistPairs(record);
  assert.equal(pairs.length, 6);

  const chainA = [
    mixed(record, 0x38, 0x40),
    mixed(record, 0x40, 0x48),
    mixed(record, 0x48, 0x50),
  ];
  const chainB = [
    mixed(record, 0x60, 0x58),
    mixed(record, 0x68, 0x60),
    mixed(record, 0x70, 0x68),
  ];
  const a1 = chainA[1];
  const b1 = chainB[1];
  const mid = { x: (a1.x + b1.x) * 0.5, y: (a1.y + b1.y) * 0.5 };
  const uB = { x: (mid.x - b1.x) / dist(mid, b1), y: (mid.y - b1.y) / dist(mid, b1) };
  const uA = { x: (mid.x - a1.x) / dist(mid, a1), y: (mid.y - a1.y) / dist(mid, a1) };

  for (let i = 0; i < 3; i++) {
    assert.ok(dist(pairs[i].src, chainB[i]) < TOL, `B[${i}] src must be the mixed chain point`);
    assert.ok(dist(pairs[i].dst, { x: chainB[i].x + uB.x, y: chainB[i].y + uB.y }) < TOL, `B[${i}] dst must be src + uB`);
    const m = moveOf(pairs[i]);
    assert.ok(Math.abs(Math.hypot(m.x, m.y) - 1) < TOL, `B[${i}] dst-src length must be 1`);
    assert.ok(Math.abs(m.x - uB.x) < TOL && Math.abs(m.y - uB.y) < TOL, `B[${i}] move must equal uB (toward mid)`);
  }
  for (let i = 0; i < 3; i++) {
    const pair = pairs[3 + i];
    assert.ok(dist(pair.src, chainA[i]) < TOL, `A[${i}] src must be the mixed chain point`);
    assert.ok(dist(pair.dst, { x: chainA[i].x + uA.x, y: chainA[i].y + uA.y }) < TOL, `A[${i}] dst must be src + uA`);
    const m = moveOf(pair);
    assert.ok(Math.abs(Math.hypot(m.x, m.y) - 1) < TOL, `A[${i}] dst-src length must be 1`);
    assert.ok(Math.abs(m.x - uA.x) < TOL && Math.abs(m.y - uA.y) < TOL, `A[${i}] move must equal uA`);
  }
  const dotAB = uA.x * uB.x + uA.y * uB.y;
  assert.ok(Math.abs(dotAB + 1) < 1e-9, `A move must oppose B move, dot=${dotAB}`);
});

test("waist pairs throw when chain midpoints coincide", () => {
  const record = new Float32Array(0x100);
  for (const offset of [0x38, 0x40, 0x48, 0x50, 0x58, 0x60, 0x68, 0x70]) {
    put(record, offset, 100, 200);
  }
  assert.throws(() => referenceWaistPairs(record), /degenerate waist direction/);
});
