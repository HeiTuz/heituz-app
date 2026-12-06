import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { resizeSkinGlossGrayscale } from "../ui/src/lib/retouch/skinGlossResize.ts";

it("preserves the native horizontal and vertical truncation at replicated boundaries", () => {
  assert.deepEqual(resizeSkinGlossGrayscale({ grayscale: Uint8Array.of(0, 1), width: 2, height: 1, size: 3 }),
    Uint8Array.of(0, 0, 1, 0, 1, 1, 0, 0, 1));
});

it("uses the exact half-size area branch including half-up ties", () => {
  assert.deepEqual(resizeSkinGlossGrayscale({ grayscale: Uint8Array.of(0, 0, 0, 2), width: 2, height: 2, size: 1 }), Uint8Array.of(1));
});

it("preserves constants, copies the identity case and defaults to the configured ROI size", () => {
  const grayscale = new Uint8Array(1000000).fill(137);
  const copy = resizeSkinGlossGrayscale({ grayscale, width: 1000, height: 1000 });
  assert.ok(copy?.every(value => value === 137));
  assert.notEqual(copy, grayscale);
  const single = resizeSkinGlossGrayscale({ grayscale: Uint8Array.of(91), width: 1, height: 1, size: 17 });
  assert.ok(single?.every(value => value === 91));
});

it("matches full-size scalar FMA reference digests for general, edge and half-scale paths", () => {
  const cases = [
    [4096, 3, "35cc6d58d1a7a1b5b5b6dc82b1c56e0accda7dadd3bc65c7e48f16c21650be4a"],
    [997, 1001, "e8eece467d72b2fc10975e38f61eafe9890e65c730fd6320ae2aa5ee38ef8efe"],
    [2000, 2000, "67c36b0bc6b27fc18d95a6d28851fd9b65dc2582102f6e18c1d7bdf666997f95"],
  ] as const;
  for (const [width, height, expected] of cases) {
    const grayscale = Uint8Array.from({ length: width * height }, (_, index) => {
      const x = index % width, y = Math.floor(index / width);
      return (x * 37 + y * 71 + x * y * 3 + 4 * 53) % 256;
    });
    const before = createHash("sha256").update(grayscale).digest("hex");
    const actual = resizeSkinGlossGrayscale({ grayscale, width, height });
    assert.ok(actual);
    assert.equal(createHash("sha256").update(actual).digest("hex"), expected);
    assert.equal(createHash("sha256").update(grayscale).digest("hex"), before);
  }
});

it("rejects invalid ROI dimensions and byte counts", () => {
  const input = { grayscale: new Uint8Array(100), width: 10, height: 10, size: 10 };
  for (const value of [0, -1, 2.5, NaN, Infinity, 4097]) {
    assert.equal(resizeSkinGlossGrayscale({ ...input, width: value }), null);
    assert.equal(resizeSkinGlossGrayscale({ ...input, height: value }), null);
  }
  for (const size of [0, -1, 1.5, NaN, Infinity, 1001]) assert.equal(resizeSkinGlossGrayscale({ ...input, size }), null);
  assert.equal(resizeSkinGlossGrayscale({ ...input, grayscale: new Uint8Array(99) }), null);
});
