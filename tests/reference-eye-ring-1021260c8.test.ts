import assert from "node:assert/strict";
import { it } from "node:test";
import { eyeRing1021260c8 } from "../ui/src/lib/retouch/referenceEyeSpline.ts";

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

it("keeps 13 samples from the first curve and the open middle of the second", () => {
  const first = [0, 1, 2, 3, 4].map((x) => ({ x, y: 0 }));
  const second = [4, 5, 6, 7, 8].map((x) => ({ x, y: 0 }));
  const out = eyeRing1021260c8(first, second);
  assert.equal(out.length, 24);
  close(out[0].x, 0);
  close(out[12].x, 4);
  close(out[13].x, 4 + 4 / 12);
  close(out[23].x, 4 + 44 / 12);
  assert.ok(out.every((p) => Math.abs(p.y) < 1e-6));
});
