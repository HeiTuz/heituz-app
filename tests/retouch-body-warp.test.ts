import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyBoundaries, bodyMapping, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { Landmark } from "../ui/src/lib/retouch/detectTypes.ts";

it("preserves strictly increasing source coordinates and continuous transitions", () => {
  for (const torso of [-0.15, 0, 0.25]) {
    for (const legs of [-0.15, 0, 0.25]) {
      const { inverse, heightScale } = bodyMapping({ ...DEFAULT_BODY, torso, legs });
      assert.ok(heightScale > 0);
      assert.equal(inverse[0], 0);
      assert.ok(Math.abs(inverse[inverse.length - 1] - 1) < 0.00001);
      for (let i = 1; i < inverse.length; i += 1) {
        assert.ok(inverse[i] > inverse[i - 1], `fold at ${i}, torso ${torso}, legs ${legs}`);
        assert.ok(inverse[i] - inverse[i - 1] < 0.001, `tear at ${i}`);
      }
      for (const y of [DEFAULT_BODY.neck, DEFAULT_BODY.waist, DEFAULT_BODY.feet]) {
        const i = Math.round((y / heightScale) * (inverse.length - 1));
        if (i < 2 || i >= inverse.length - 2) continue;
        const left = inverse[i] - inverse[i - 1];
        const right = inverse[i + 1] - inverse[i];
        assert.ok(Math.abs(left - right) < 0.00003, `visible seam at ${y}`);
      }
    }
  }
});

it("keeps both endpoints without cropping when output height is fixed", () => {
  const { inverse, heightScale } = bodyMapping({ ...DEFAULT_BODY, torso: -0.15, legs: 0.25, keepHeight: true });
  // The compensation is solved with midpoint sums while forward integrates with trapezoids, so a
  // strong leg stretch leaves ~2e-5 of drift: under 0.1 px on a 4000 px photo, gone after rounding.
  assert.ok(Math.abs(heightScale - 1) < 0.0001);
  assert.equal(inverse[0], 0);
  assert.ok(Math.abs(inverse[inverse.length - 1] - 1) < 0.00001);
  for (let i = 1; i < inverse.length; i += 1) assert.ok(inverse[i] > inverse[i - 1]);
});

it("requires visible ankles before using pose boundaries", () => {
  const pose: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  for (const i of [11, 12]) pose[i] = { x: 0.5, y: 0.25, z: 0, visibility: 1 };
  for (const i of [23, 24]) pose[i] = { x: 0.5, y: 0.53, z: 0, visibility: 1 };
  for (const i of [27, 28]) pose[i] = { x: 0.5, y: 0.86, z: 0, visibility: 1 };
  assert.ok(bodyBoundaries(pose));
  pose[28] = { ...pose[28], visibility: 0.38 };
  assert.equal(bodyBoundaries(pose), null);
  const manual = bodyMapping({
    ...DEFAULT_BODY, neck: 0.16, waist: 0.42, feet: 0.95, legs: 0.2, manual: true,
  });
  assert.ok(manual.heightScale > 1);
  assert.ok(manual.inverse[1024] > 0 && manual.inverse[1024] < 1);
});
