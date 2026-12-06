import { test } from "node:test";
import assert from "node:assert/strict";
import { bodyDisplacement, bodyMapping, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { forwardLandmark } from "../ui/src/lib/retouch/landmarkWarp.ts";

test("displayed landmarks follow body distortion instead of staying on original pixels", () => {
  // The leg stretch is the full-width row remap; a point below the knee moves with it.
  const body = { ...DEFAULT_BODY, legs: 0.5 };
  const map = bodyDisplacement(body);
  const mapping = bodyMapping(body);
  const point = { x: 0.5, y: 0.8, z: 0 };
  const actual = forwardLandmark(point, map);
  const index = Math.round(point.y * (mapping.forward.length - 1));
  const expected = mapping.forward[index] / mapping.heightScale;
  assert.ok(Math.abs(actual.y - expected) < 0.001);
  assert.ok(Math.abs(actual.y - point.y) > 0.005);
  assert.ok(Math.abs(actual.x - point.x) < 0.00001);
});
