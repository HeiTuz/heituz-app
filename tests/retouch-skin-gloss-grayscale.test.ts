import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { convertSkinGlossGrayscale } from "../ui/src/lib/retouch/skinGlossGrayscale.ts";

it("uses RGB order and the 15-bit half-up rounding contract", () => {
  const pixels = Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 128, 128, 128, 0, 12, 4);
  assert.deepEqual(convertSkinGlossGrayscale(pixels, 3), Uint8Array.of(0, 255, 76, 150, 29, 128, 8));
});

it("ignores RGBA alpha and preserves either byte input type", () => {
  const pixels = Uint8ClampedArray.of(255, 0, 0, 0, 255, 0, 0, 255, 0, 255, 0, 127);
  const before = pixels.slice(), actual = convertSkinGlossGrayscale(pixels, 4);
  assert.deepEqual(actual, Uint8Array.of(76, 76, 150));
  assert.deepEqual(pixels, before);
  assert.notEqual(actual?.buffer, pixels.buffer);
  assert.equal(convertSkinGlossGrayscale(new Uint8Array(5), 3), null);
  assert.equal(convertSkinGlossGrayscale(new Uint8Array(7), 4), null);
  assert.deepEqual(convertSkinGlossGrayscale(new Uint8Array(), 3), new Uint8Array());
});

it("pins every RGB triplet to the independently reconstructed integer-kernel digest", () => {
  const pixels = new Uint8Array(256 * 256 * 256 * 3);
  let offset = 0;
  for (let red = 0; red < 256; red += 1) for (let green = 0; green < 256; green += 1) for (let blue = 0; blue < 256; blue += 1) {
    pixels[offset++] = red; pixels[offset++] = green; pixels[offset++] = blue;
  }
  const actual = convertSkinGlossGrayscale(pixels, 3);
  assert.ok(actual);
  assert.equal(actual.length, 16777216);
  assert.equal(createHash("sha256").update(actual).digest("hex"), "6d4f6d7f4301c52d2672db66451b4a06a5502bef956dd81b577660f956f410ae");
});
