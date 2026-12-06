import assert from "node:assert/strict";
import { it } from "node:test";
import { legGlobalStretch } from "../ui/src/lib/retouch/referenceLegStretch.ts";

const base = { degree: 1.255, ratio: 1, thigh: 1, shin: 1, segment: 0.5, reference: 1 };

it("returns 0 below the 30% segment gate", () => {
  assert.equal(legGlobalStretch({ ...base, segment: 0.29 }), 0);
});

it("keeps the formula value exactly at the 30% segment gate", () => {
  const result = legGlobalStretch({ ...base, segment: 0.3 });
  assert.ok(result > 0);
  assert.ok(Math.abs(result - (1.255 - 1) * 1 * (0.35 * 1 + 1.0 * 1)) < 1e-12);
});

it("returns 0 stretch at degree 1 and below", () => {
  assert.equal(legGlobalStretch({ ...base, degree: 1 }), 0);
  assert.equal(legGlobalStretch({ ...base, degree: 0.4 }), 0);
});

it("matches the 407 max-degree formula for thigh 1, shin 1, ratio 1", () => {
  const result = legGlobalStretch({ ...base });
  assert.ok(Math.abs(result - (1.255 - 1) * 1 * (0.35 + 1.0)) < 1e-12);
});

it("multiplies a negative ratio as given", () => {
  const result = legGlobalStretch({ ...base, ratio: -0.5, degree: 2 });
  assert.ok(result < 0);
  assert.ok(Math.abs(result - (2 - 1) * -0.5 * (0.35 * 1 + 1.0 * 1)) < 1e-12);
});

it("returns 0 when reference is not positive", () => {
  assert.equal(legGlobalStretch({ ...base, reference: 0 }), 0);
  assert.equal(legGlobalStretch({ ...base, reference: -2 }), 0);
});
