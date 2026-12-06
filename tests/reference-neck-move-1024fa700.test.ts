import assert from "node:assert/strict";
import { it } from "node:test";
import {
  NECK_LENGTH_FLAG,
  NECK_MOVE_1024FA700_KEYS,
  neckMove1024fa700,
} from "../ui/src/lib/retouch/referenceNeckMove1024fa700.ts";

const unitLength = {
  inner: 1,
  ear: 1,
  circle: 1,
  pointFactor: 1,
  L: 1,
};

it("moves 0.25, 0.75, and 1 on x when P is (3,0), v8 is origin, and length args are 1", () => {
  const [quarter, threeQuarter, full] = neckMove1024fa700({
    P: { x: 3, y: 0 },
    v8: { x: 0, y: 0 },
    ...unitLength,
  });
  assert.deepEqual(quarter, { x: 0.25, y: 0 });
  assert.deepEqual(threeQuarter, { x: 0.75, y: 0 });
  assert.deepEqual(full, { x: 1, y: 0 });
});

it("returns a zero move when |P-v8| is 0", () => {
  const [quarter, threeQuarter, full] = neckMove1024fa700({
    P: { x: 1, y: 2 },
    v8: { x: 1, y: 2 },
    ...unitLength,
  });
  assert.deepEqual(quarter, { x: 0, y: 0 });
  assert.deepEqual(threeQuarter, { x: 0, y: 0 });
  assert.deepEqual(full, { x: 0, y: 0 });
});

it("keeps flag 410 and the seven key immediates", () => {
  assert.equal(NECK_LENGTH_FLAG, 410);
  assert.deepEqual(NECK_MOVE_1024FA700_KEYS, [0xbb, 0xb8, 0xb5, 0xb1, 0xad, 0xaa, 0xa7]);
});
