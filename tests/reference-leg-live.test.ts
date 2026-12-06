import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyMapping, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";

it("does not treat the width sliders as 30094 or 30095", () => {
  const plain = bodyMapping({ ...DEFAULT_BODY, legs: 1 });
  const widthOnly = bodyMapping({ ...DEFAULT_BODY, legs: 1, thigh: 1, shank: 1 });
  assert.equal(widthOnly.heightScale, plain.heightScale);
});

it("scales the 407 leg stretch by the thigh (30094) and calf (30095) values, both 100 by default", () => {
  const plain = bodyMapping({ ...DEFAULT_BODY, legs: 1 });
  const weighted = bodyMapping({ ...DEFAULT_BODY, legs: 1, legThigh: 1, legShin: 1 });
  assert.equal(weighted.heightScale, plain.heightScale);
  const thighOnly = bodyMapping({ ...DEFAULT_BODY, legs: 1, legThigh: 1, legShin: 0 });
  const calfOnly = bodyMapping({ ...DEFAULT_BODY, legs: 1, legThigh: 0, legShin: 1 });
  assert.ok(thighOnly.heightScale > 1 && calfOnly.heightScale > thighOnly.heightScale);
  const zeroFactors = bodyMapping({ ...DEFAULT_BODY, legs: 1, legThigh: 0, legShin: 0 });
  assert.equal(zeroFactors.heightScale, bodyMapping(DEFAULT_BODY).heightScale);
});

it("drops the weighted leg stretch when the segment is under 30 percent", () => {
  const full = bodyMapping({ ...DEFAULT_BODY, legs: 1, legThigh: 1, legShin: 1, legSegment: 0.4, legReference: 1 });
  const short = bodyMapping({ ...DEFAULT_BODY, legs: 1, legThigh: 1, legShin: 1, legSegment: 0.2, legReference: 1 });
  assert.ok(full.heightScale > short.heightScale);
  assert.equal(short.heightScale, bodyMapping(DEFAULT_BODY).heightScale);
});

it("keeps every row above the thigh zone in place and stretches only below the hip", () => {
  // juri-fullbody-leglen*: the image above the thigh zone does not move.
  const { inverse, heightScale } = bodyMapping({ ...DEFAULT_BODY, neck: 0.25, waist: 0.45, feet: 0.84, legs: 1 });
  const last = inverse.length - 1;
  const start = 0.45 + (0.84 - 0.45) * 0.122 - 0.012;
  for (let i = 0; i * heightScale / last < start; i += 1) {
    assert.ok(Math.abs(inverse[i] - i * heightScale / last) < 1e-5, "row " + i + " moved");
  }
  const knee = Math.round(0.75 / heightScale * last);
  assert.ok(inverse[knee] < 0.75 - 0.01, "the knee did not move down");
});
