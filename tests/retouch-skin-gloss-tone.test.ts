import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { prepareSkinGlossDetectionTones } from "../ui/src/lib/retouch/skinGlossTone.ts";
import { buildSkinGlossMaskFromGrayscale } from "../ui/src/lib/retouch/skinGlossMask.ts";

it("maps shadows, the 128/129 join, and highlights to fixed byte values", () => {
  const grayscale = Uint8Array.of(0, 1, 16, 32, 64, 96, 127, 128, 129, 160, 192, 224, 230, 240, 254, 255);
  assert.deepEqual(prepareSkinGlossDetectionTones(grayscale), Uint8Array.of(0, 0, 2, 11, 39, 80, 126, 127, 129, 170, 206, 235, 239, 246, 254, 255));
});

it("pins all 256 bytes to the independently reconstructed scalar and SIMD digest", () => {
  const tones = prepareSkinGlossDetectionTones(Uint8Array.from({ length: 256 }, (_, index) => index));
  assert.equal(createHash("sha256").update(tones).digest("hex"), "70e3675dddf58db8ed964826e0d481276f8a34fe061783bb1c0d543a0aedb2e0");
});

it("preserves the black/white endpoints and monotonic order over every byte", () => {
  const grayscale = Uint8Array.from({ length: 256 }, (_, index) => index);
  const before = grayscale.slice(), tones = prepareSkinGlossDetectionTones(grayscale);
  assert.equal(tones[0], 0);
  assert.equal(tones[255], 255);
  for (let index = 1; index < tones.length; index += 1) assert.ok((tones[index] ?? 0) >= (tones[index - 1] ?? 0));
  assert.deepEqual(grayscale, before);
  assert.notEqual(tones, grayscale);
  tones.fill(0);
  assert.equal(prepareSkinGlossDetectionTones(Uint8Array.of(230))[0], 239);
  assert.deepEqual(prepareSkinGlossDetectionTones(new Uint8Array()), new Uint8Array());
});

it("prepares grayscale exactly once before histogram selection, clipping and blur", () => {
  const size = 10, grayscale = new Uint8Array(100).fill(80);
  const statisticsMask = new Uint8Array(100).fill(255), clipMask = statisticsMask.slice();
  grayscale[2 * size + 2] = 230;
  grayscale[7 * size + 7] = 250;
  clipMask[7 * size + 7] = 0;
  const before = grayscale.slice();
  const result = buildSkinGlossMaskFromGrayscale({ grayscale, statisticsMask, clipMask, size, detectWeight: 0.02, radius: 1 });
  assert.equal(result?.threshold, 239);
  assert.equal(result?.mask[2 * size + 2], 63);
  assert.equal(result?.mask[7 * size + 6], 0);
  assert.equal(result?.mask.filter(value => value !== 0).length, 9);
  assert.deepEqual(grayscale, before);
});

it("rejects invalid grayscale ROI dimensions before processing", () => {
  const grayscale = new Uint8Array(100), statisticsMask = new Uint8Array(100), clipMask = statisticsMask.slice();
  const input = { grayscale, statisticsMask, clipMask, size: 10, detectWeight: 0.04, radius: 1 };
  for (const size of [0, -1, 2.5, NaN, Infinity, 1001]) assert.equal(buildSkinGlossMaskFromGrayscale({ ...input, size }), null);
  assert.equal(buildSkinGlossMaskFromGrayscale({ ...input, grayscale: new Uint8Array(99) }), null);
  assert.equal(buildSkinGlossMaskFromGrayscale({ ...input, statisticsMask: new Uint8Array(99) }), null);
});
