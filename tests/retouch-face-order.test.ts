import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { sortFacesLeftToRight } from "../ui/src/lib/retouch/face/order.ts";

describe("sortFacesLeftToRight", () => {
  const at = (x: number, y = 0.5): Landmark[] => Array.from({ length: 5 }, () => ({ x, y, z: 0 }));

  it("orders by position on the photo and keeps the detector's order for ties", () => {
    const [a, b, c, d] = [at(0.8), at(0.2), at(0.5), at(0.5, 0.9)];
    assert.deepEqual(sortFacesLeftToRight([a, b, c, d]), [b, c, d, a]);
    assert.deepEqual(sortFacesLeftToRight([d, c]), [d, c]);
  });

  it("handles none, one, and a face with no usable points", () => {
    assert.deepEqual(sortFacesLeftToRight([]), []);
    const only = at(0.3);
    assert.deepEqual(sortFacesLeftToRight([only]), [only]);
    const broken = [{ x: Number.NaN, y: 0, z: 0 }];
    const good = at(0.9);
    assert.deepEqual(sortFacesLeftToRight([broken, good]), [good, broken]);
  });

  it("does not change the input", () => {
    const input = [at(0.9), at(0.1)];
    sortFacesLeftToRight(input);
    assert.equal(input[0][0].x, 0.9);
  });
});
