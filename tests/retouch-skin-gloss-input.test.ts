import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { buildSkinGlossMaskFromGrayRoi, buildSkinGlossMaskFromRgbRoi } from "../ui/src/lib/retouch/skinGlossInput.ts";

it("converts a red RGB ROI before detection tone and highlight selection", () => {
  const pixels = Uint8Array.of(255, 0, 0);
  const result = buildSkinGlossMaskFromRgbRoi({ pixels, channels: 3, width: 1, height: 1, size: 1,
    statisticsMask: Uint8Array.of(255), clipMask: Uint8Array.of(255), detectWeight: 1, radius: 0 });
  assert.equal(result?.threshold, 54);
  assert.deepEqual(result?.mask, Uint8Array.of(255));
  assert.deepEqual(pixels, Uint8Array.of(255, 0, 0));
});

it("resizes grayscale before tone, selection, clipping and blur", () => {
  const statisticsMask = new Uint8Array(100).fill(255), clipMask = statisticsMask.slice();
  clipMask[55] = 0;
  const result = buildSkinGlossMaskFromGrayRoi({ grayscale: new Uint8Array(6).fill(255), width: 2, height: 3,
    size: 10, statisticsMask, clipMask, detectWeight: 0.04, radius: 1 });
  assert.equal(result?.threshold, 255);
  assert.equal(result?.mask[55], 191);
  assert.equal(result?.mask[0], 255);
});

it("distinguishes grayscale-before-resize and tone-after-resize on a nonuniform RGB ROI", () => {
  const pixels = Uint8Array.of(188, 127, 12, 247, 67, 95, 50, 163, 178, 109, 153, 5, 168, 119, 88, 227, 59, 171);
  const statisticsMask = new Uint8Array(36).fill(255), clipMask = statisticsMask.slice();
  clipMask[10] = 0;
  const result = buildSkinGlossMaskFromRgbRoi({ pixels, channels: 3, width: 3, height: 2, size: 6,
    statisticsMask, clipMask, detectWeight: 0.2, radius: 1 });
  assert.ok(result);
  assert.equal(result.threshold, 129);
  assert.equal(createHash("sha256").update(result.mask).digest("hex"), "63ac1296ac286bd6a56f16b48bd4be9389112bd74947a211f4ac6f360e589795");
});

it("accepts RGBA with ignored alpha and refuses shape or output-mask mismatches", () => {
  const input = { pixels: Uint8ClampedArray.of(255, 0, 0, 0), channels: 4, width: 1, height: 1, size: 1,
    statisticsMask: Uint8Array.of(255), clipMask: Uint8Array.of(255), detectWeight: 1, radius: 0 } as const;
  assert.equal(buildSkinGlossMaskFromRgbRoi(input)?.threshold, 54);
  assert.equal(buildSkinGlossMaskFromRgbRoi({ ...input, width: 0 }), null);
  assert.equal(buildSkinGlossMaskFromRgbRoi({ ...input, width: 2 }), null);
  assert.equal(buildSkinGlossMaskFromRgbRoi({ ...input, pixels: new Uint8Array(3) }), null);
  assert.equal(buildSkinGlossMaskFromRgbRoi({ ...input, statisticsMask: new Uint8Array() }), null);
});
