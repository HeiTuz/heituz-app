import assert from "node:assert/strict";
import { it } from "node:test";
import { blurSkinGlossMask } from "../ui/src/lib/retouch/skinGlossBlur.ts";
import { buildSkinGlossMask } from "../ui/src/lib/retouch/skinGlossMask.ts";

function reference(source: Uint8Array, size: number, requested: number): Uint8Array {
  const radius = Math.min(requested, Math.max(0, Math.floor((size - 2) / 4)));
  const first = new Uint8Array(source.length), second = new Uint8Array(source.length);
  const divisor = (radius + 1) ** 2;
  for (const axis of [0, 1]) {
    const input = axis === 0 ? source : first, output = axis === 0 ? first : second;
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
      let sum = 0;
      for (let offset = -radius; offset <= radius; offset += 1) {
        const sx = Math.max(0, Math.min(size - 1, x + (axis === 0 ? offset : 0)));
        const sy = Math.max(0, Math.min(size - 1, y + (axis === 1 ? offset : 0)));
        sum += (input[sy * size + sx] ?? 0) * (radius + 1 - Math.abs(offset));
      }
      output[y * size + x] = Math.floor(sum / divisor);
    }
  }
  return second;
}

function referencePixel(source: Uint8Array, size: number, x: number, y: number, radius: number): number {
  const divisor = (radius + 1) ** 2;
  let sum = 0;
  for (let dy = -radius; dy <= radius; dy += 1) {
    const sy = Math.max(0, Math.min(size - 1, y + dy));
    let row = 0;
    for (let dx = -radius; dx <= radius; dx += 1) {
      const sx = Math.max(0, Math.min(size - 1, x + dx));
      row += (source[sy * size + sx] ?? 0) * (radius + 1 - Math.abs(dx));
    }
    sum += Math.floor(row / divisor) * (radius + 1 - Math.abs(dy));
  }
  return Math.floor(sum / divisor);
}

it("matches direct weighted convolution at edges, corners, odd sizes and capped radii", () => {
  for (const size of [1, 2, 5, 6, 7, 10, 17, 32, 63]) for (const radius of [0, 1, 2, 7, 31, 32, 68]) {
    const mask = Uint8Array.from({ length: size * size }, (_, index) => (index * 149 + size * 47) % 256);
    const before = mask.slice();
    assert.deepEqual(blurSkinGlossMask({ mask, size, radius }), reference(mask, size, radius));
    assert.deepEqual(mask, before);
  }
});

it("has a triangular impulse response rather than a flat box response", () => {
  const size = 14, mask = new Uint8Array(size * size);
  mask[7 * size + 7] = 255;
  const result = blurSkinGlossMask({ mask, size, radius: 1 });
  assert.ok(result);
  assert.deepEqual([...result.slice(6 * size + 6, 6 * size + 9)], [15, 31, 15]);
  assert.deepEqual([...result.slice(7 * size + 6, 7 * size + 9)], [31, 63, 31]);
  assert.deepEqual([...result.slice(8 * size + 6, 8 * size + 9)], [15, 31, 15]);
});

it("preserves a constant million-pixel mask at each configured radius", () => {
  const size = 1000, mask = new Uint8Array(size * size).fill(137);
  for (const radius of [31, 32, 68]) {
    const result = blurSkinGlossMask({ mask, size, radius });
    assert.ok(result);
    assert.notEqual(result, mask);
    assert.ok(result.every(value => value === 137));
  }
  assert.ok(mask.every(value => value === 137));
});

it("matches direct nonconstant samples at the actual configured radii without a radius cap", () => {
  const size = 1000;
  const mask = Uint8Array.from({ length: size * size }, (_, index) => {
    const x = index % size, y = Math.floor(index / size);
    return (x * 13 + y * 71 + (x * y) % 113) % 256;
  });
  for (const radius of [31, 32, 68]) {
    const result = blurSkinGlossMask({ mask, size, radius });
    assert.ok(result);
    for (const [x, y] of [[0, 0], [999, 999], [500, 500], [32, 73], [68, 32]]) {
      assert.ok(x !== undefined && y !== undefined);
      assert.equal(result[y * size + x], referencePixel(mask, size, x, y, radius));
    }
  }
});

it("selects and clips highlights before softening the resulting mask", () => {
  const size = 10, tones = new Uint8Array(size * size).fill(80);
  const statisticsMask = new Uint8Array(tones.length).fill(255), clipMask = statisticsMask.slice();
  tones[5 * size + 5] = 230;
  const expected = new Uint8Array(tones.length);
  expected[5 * size + 5] = 255;
  const result = buildSkinGlossMask({ tones, statisticsMask, clipMask, size, detectWeight: 0.01, radius: 1 });
  assert.equal(result?.threshold, 230);
  assert.deepEqual(result?.mask, reference(expected, size, 1));
  assert.equal(buildSkinGlossMask({ tones, statisticsMask, clipMask, size, detectWeight: NaN, radius: 1 }), null);
  assert.equal(buildSkinGlossMask({ tones, statisticsMask, clipMask, size, detectWeight: 0.01, radius: NaN }), null);
});

it("removes a clipped highlight before it can spread into neighboring pixels", () => {
  const size = 10, tones = new Uint8Array(100).fill(80);
  const statisticsMask = new Uint8Array(100).fill(255), clipMask = statisticsMask.slice();
  tones[2 * size + 2] = 230;
  tones[7 * size + 7] = 250;
  clipMask[7 * size + 7] = 0;
  const expected = new Uint8Array(100);
  expected[2 * size + 2] = 255;
  const result = buildSkinGlossMask({ tones, statisticsMask, clipMask, size, detectWeight: 0.02, radius: 1 });
  assert.equal(result?.threshold, 230);
  assert.deepEqual(result?.mask, reference(expected, size, 1));
  assert.equal(result?.mask[2 * size + 2], 63);
  assert.equal(result?.mask[7 * size + 6], 0);
});

it("rejects invalid buffers and radii and keeps the input texture for a zero radius", () => {
  const mask = new Uint8Array(100);
  assert.equal(blurSkinGlossMask({ mask, size: 10, radius: 0 }), mask);
  for (const size of [0, -1, 2.5, NaN, Infinity, 1001]) assert.equal(blurSkinGlossMask({ mask, size, radius: 1 }), null);
  for (const radius of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(blurSkinGlossMask({ mask, size: 10, radius }), null);
  }
  assert.equal(blurSkinGlossMask({ mask: new Uint8Array(99), size: 10, radius: 1 }), null);
});
