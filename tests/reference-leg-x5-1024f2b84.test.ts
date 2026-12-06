import assert from "node:assert/strict";
import { it } from "node:test";
import { legX51024f2b84 } from "../ui/src/lib/retouch/referenceLegX5_1024f2b84.ts";

it("returns 0 when a0 is 2, d0 is 1-1, and d1 is 0", () => {
  const result = legX51024f2b84({
    p0: 0,
    p4: 0,
    p0xa8: 2,
    p0xac: 0,
    p0xb0: 1,
    p0xb4: 0,
  });
  assert.equal(result, 0);
});

it("returns 6 when d0 is 0 and d1 is -3", () => {
  const result = legX51024f2b84({
    p0: 0,
    p4: 0,
    p0xa8: 0,
    p0xac: 0,
    p0xb0: 0,
    p0xb4: 3,
  });
  assert.equal(result, 6);
});
