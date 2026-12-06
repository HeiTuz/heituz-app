import assert from "node:assert/strict";
import { it } from "node:test";
import {
  faceWidthDeform,
  faceWidthEndpoint,
  faceWidthParamClass,
  faceWidthParamClasses,
  faceWidthShrinkDegree,
  signedSquare,
} from "../ui/src/lib/retouch/referenceFaceWidth.ts";

it("squares a positive degree and negates the square otherwise", () => {
  assert.equal(signedSquare(0.5), 0.25);
  assert.equal(signedSquare(-0.5), -0.25);
  assert.ok(signedSquare(0) === 0);
});

it("maps the shrink input through degree 1, 0, 0", () => {
  assert.equal(faceWidthShrinkDegree(0), 1);
  assert.equal(faceWidthShrinkDegree(0.25), 0.5);
  assert.equal(faceWidthShrinkDegree(0.5), 0);
  assert.equal(faceWidthShrinkDegree(1), 0);
  assert.equal(faceWidthShrinkDegree(1.2), 1.2);
});

it("classifies a 27-long param list by absolute value", () => {
  assert.equal(faceWidthParamClass(0.01), -1);
  assert.equal(faceWidthParamClass(-0.2), 1);
  assert.equal(faceWidthParamClass(0.75), 1);
  assert.equal(faceWidthParamClass(0.750001), 0);
  const params = Array.from({ length: 27 }, (_, index) => index === 0 ? 0.8 : 0.2);
  const classes = faceWidthParamClasses(params);
  assert.equal(classes.length, 27);
  assert.equal(classes[0], 0);
  assert.equal(classes[1], 1);
  assert.throws(() => faceWidthParamClasses([0.2]), /27 values/);
});

it("builds the endpoint from the direction point and param", () => {
  assert.deepEqual(faceWidthEndpoint({ x: 0, y: 1 }, { x: 2, y: 3 }, 0.25), { x: 1, y: 2 });
});

it("moves a vertex inside the radius and leaves an outside vertex", () => {
  const pairs = [{ s: { x: 0, y: 0 }, e: { x: 1, y: 0 } }];
  const moved = faceWidthDeform({ x: 0.25, y: 0 }, pairs, 1, [1]);
  const window = (Math.cos(Math.PI * 0.25) + 1) / 2;
  assert.ok(Math.abs(moved.x - (0.25 + window)) < 1e-12);
  assert.equal(moved.y, 0);
  assert.deepEqual(faceWidthDeform({ x: 2, y: 0 }, pairs, 1, [1]), { x: 2, y: 0 });
  assert.deepEqual(faceWidthDeform({ x: 0.25, y: 0 }, pairs, 0, [1]), { x: 0.25, y: 0 });
  assert.throws(() => faceWidthDeform({ x: 0, y: 0 }, pairs, 1, []), /factor length/);
});
