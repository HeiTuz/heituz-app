import assert from "node:assert/strict";
import { it } from "node:test";
import { selectSkinGlossHighlights, type SkinGlossSelectionInput } from "../ui/src/lib/retouch/skinGlossSelection.ts";

function input(tones: readonly number[], detectWeight = 0.25): SkinGlossSelectionInput {
  return {
    tones: Uint8Array.from(tones),
    statisticsMask: new Uint8Array(tones.length).fill(255),
    clipMask: new Uint8Array(tones.length).fill(255),
    size: Math.sqrt(tones.length),
    detectWeight,
  };
}

it("includes all pixels tied at the selected bright rank", () => {
  const result = selectSkinGlossHighlights(input([2, 128, 128, 128]));
  assert.equal(result?.threshold, 128);
  assert.deepEqual(result?.mask, Uint8Array.of(0, 255, 255, 255));
});

it("counts nonzero statistics pixels but keeps the full ROI as the target denominator", () => {
  const prepared = input([2, 60, 100, 240], 0.5);
  prepared.statisticsMask.set([0, 1, 255, 0]);
  const result = selectSkinGlossHighlights(prepared);
  assert.equal(result?.threshold, 60);
  assert.deepEqual(result?.mask, Uint8Array.of(0, 255, 255, 255));
});

it("clips the comparison result with byte AND, preserving a fractional clip byte", () => {
  const prepared = input([4, 80, 120, 200], 0.75);
  prepared.clipMask.set([255, 77, 0, 128]);
  const result = selectSkinGlossHighlights(prepared);
  assert.equal(result?.threshold, 80);
  assert.deepEqual(result?.mask, Uint8Array.of(0, 77, 0, 128));
});

it("uses the 255 fallback when the requested count cannot be reached", () => {
  const prepared = input([100, 150, 200, 255], 1);
  prepared.statisticsMask.fill(0);
  const result = selectSkinGlossHighlights(prepared);
  assert.equal(result?.threshold, 255);
  assert.deepEqual(result?.mask, Uint8Array.of(0, 0, 0, 255));
});

it("uses the first descending bin when the truncated target is zero", () => {
  const result = selectSkinGlossHighlights(input([0, 100, 239, 240], 0.01));
  assert.equal(result?.threshold, 255);
  assert.deepEqual(result?.mask, Uint8Array.of(0, 0, 0, 0));
});

it("rounds the count in float32 before truncating it", () => {
  const prepared = input(Array.from({ length: 100 }, (_, index) => index), 0.29);
  assert.equal(Math.trunc(0.29 * 100), 28);
  const result = selectSkinGlossHighlights(prepared);
  assert.equal(result?.threshold, 71);
  assert.equal(result?.mask.filter(value => value !== 0).length, 29);
});

it("handles the configured million-pixel ROI with the expected tied cutoff", () => {
  const prepared = input(Array.from({ length: 1000000 }, (_, index) => index % 256), 0.04);
  const result = selectSkinGlossHighlights(prepared);
  assert.equal(result?.threshold, 245);
  assert.equal(result?.mask.filter(value => value !== 0).length, 11 * 3906);
});

it("matches an independent sorting oracle across masks, weights and byte ties", () => {
  for (let variant = 0; variant < 24; variant += 1) {
    const size = 17, length = size * size;
    const tones = Uint8Array.from({ length }, (_, index) => (index * 137 + variant * 19) % 256);
    const statisticsMask = Uint8Array.from({ length }, (_, index) => index % (variant + 2) ? 1 : 0);
    const clipMask = Uint8Array.from({ length }, (_, index) => (index * 29) % 256);
    const detectWeight = [0.01, 0.02, 0.04, 0.1, 0.5, 1][variant % 6] ?? 0;
    const ranked = [...tones].filter((_, index) => statisticsMask[index] !== 0).sort((a, b) => b - a);
    const count = Math.trunc(Math.fround(Math.fround(detectWeight) * length));
    const threshold = count > 0 ? (ranked[count - 1] ?? 255) : 255;
    const before = [tones.slice(), statisticsMask.slice(), clipMask.slice()];
    const result = selectSkinGlossHighlights({ tones, statisticsMask, clipMask, size, detectWeight });
    assert.ok(result);
    assert.equal(result.threshold, threshold);
    assert.deepEqual(result.mask, tones.map((value, index) => value >= threshold ? (clipMask[index] ?? 0) : 0));
    assert.deepEqual([tones, statisticsMask, clipMask], before);
    assert.notEqual(result.mask, tones);
  }
});

it("rejects invalid dimensions, masks and weights without changing inputs", () => {
  const good = input([1, 2, 3, 4]);
  for (const bad of [
    { ...good, size: 1.5 }, { ...good, size: 0 }, { ...good, size: 1001 },
    { ...good, size: NaN }, { ...good, statisticsMask: new Uint8Array(3) },
    { ...good, clipMask: new Uint8Array(3) }, { ...good, tones: new Uint8Array(3) },
    ...[-1, 1.1, NaN, Infinity].map(detectWeight => ({ ...good, detectWeight })),
  ]) assert.equal(selectSkinGlossHighlights(bad), null);
  assert.deepEqual(good.tones, Uint8Array.of(1, 2, 3, 4));
});
