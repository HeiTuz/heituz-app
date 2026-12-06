import assert from "node:assert/strict";
import { it } from "node:test";
import { segmentChordSamples1020ea728 } from "../ui/src/lib/retouch/referenceEyeSpline.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("samples each segment with that segment's weights", () => {
  const out = segmentChordSamples1020ea728(
    [{ x: 0, y: 0 }, { x: 10, y: 0 }],
    [[0, 0.5, 1]],
    99,
  );
  assert.equal(out.length, 3);
  close(out[0].x, 0);
  close(out[1].x, 5);
  close(out[2].x, 10);
});

it("falls back to the inclusive sampler when the segment count does not match", () => {
  const out = segmentChordSamples1020ea728(
    [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 10, y: 0 }],
    [],
    2,
  );
  assert.equal(out.length, 2);
  close(out[0].x, 0);
  close(out[1].x, 10);
});
