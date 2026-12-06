import assert from "node:assert/strict";
import { it } from "node:test";
import {
  browNorm102127af4,
  type BrowNorm102127af4Points,
} from "../ui/src/lib/retouch/referenceBrowNorm102127af4.ts";

const point = { x: 10, y: 20 };
const ten: BrowNorm102127af4Points = [point, point, point, point, point, point, point, point, point, point];

it("maps (10, 20) with w23=2, w24=4, w25=2, w26=4 to (4, 4)", () => {
  const out = browNorm102127af4(ten, 2, 4, 2, 4);
  assert.equal(out.length, 10);
  for (const hit of out) {
    assert.equal(hit.x, 4);
    assert.equal(hit.y, 4);
  }
});
