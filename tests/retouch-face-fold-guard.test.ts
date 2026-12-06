import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { relaxFolds } from "../ui/src/lib/retouch/face/foldGuard.ts";

describe("relaxFolds reports how much it eased", () => {
  const SIZE = 16;
  /** Identity backward map on a SIZE x SIZE grid. */
  const identity = (): Float32Array => {
    const data = new Float32Array(SIZE * SIZE * 2);
    for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
      data[(y * SIZE + x) * 2] = (x + 0.5) / SIZE;
      data[(y * SIZE + x) * 2 + 1] = (y + 0.5) / SIZE;
    }
    return data;
  };
  /** before + factor * (mirror - before): the x Jacobian is 1 - 2 * factor everywhere. */
  const mirrored = (before: Float32Array, factor: number): Float32Array => {
    const data = before.slice();
    for (let i = 0; i < data.length; i += 2) data[i] = before[i] + factor * ((1 - before[i]) - before[i]);
    return data;
  };

  it("returns 1 and leaves the map byte-identical when nothing folds", () => {
    const before = identity();
    const data = mirrored(before, 0.2);
    const copy = data.slice();
    assert.equal(relaxFolds(data, before, SIZE, SIZE), 1);
    assert.deepEqual(Array.from(data), Array.from(copy));
  });

  it("returns the kept gain when it scales the edit down, and the map is that mix", () => {
    const before = identity();
    const data = mirrored(before, 1);
    const target = data.slice();
    const gain = relaxFolds(data, before, SIZE, SIZE);
    assert.ok(gain > 0.3 && gain < 0.4, `gain ${gain}`);
    for (const i of [2, 40, 100]) assert.ok(Math.abs(data[i] - (before[i] + (target[i] - before[i]) * gain)) < 1e-6);
  });

  it("returns 0 when only a sliver of the edit would be safe", () => {
    const before = identity();
    const data = mirrored(before, 60);
    const gain = relaxFolds(data, before, SIZE, SIZE);
    assert.equal(gain, 0);
    for (let i = 0; i < data.length; i += 2) assert.ok(Math.abs(data[i] - before[i]) < 1e-6);
  });
});
