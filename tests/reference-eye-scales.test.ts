import assert from "node:assert/strict";
import { it } from "node:test";
import { eyeCall102264080Offset, eyeCenterDelta, eyePositiveDelta, eyeRecordDirection, eyeRotate } from "../ui/src/lib/retouch/referenceEyeInner.ts";
import { EYE_CALL_102264080_MOVE, EYE_FOLLOW_SCALES, EYE_PASS_CALLS, eyeCall102263790Param, eyeCall102264080Param, eyeCall1022644a8Param, eyeCall1022648c8Param, eyeCall102264d80Param, eyeDegreePeak, eyeDeformParam, eyeInnerForwardScale } from "../ui/src/lib/retouch/referenceEyeScales.ts";

it("keeps the five follow-up scales from the eye caller immediates", () => {
  assert.deepEqual(EYE_FOLLOW_SCALES.map((item) => item.call), [
    "0x102263790", "0x102264080", "0x1022644a8", "0x1022648c8", "0x102264d80",
  ]);
  assert.ok(Math.abs(EYE_FOLLOW_SCALES[0].scale - 0.12) < 1e-5);
  assert.ok(Math.abs(EYE_FOLLOW_SCALES[1].scale - 0.8) < 1e-5);
  assert.ok(Math.abs(EYE_FOLLOW_SCALES[2].scale - 0.06) < 1e-5);
  assert.ok(Math.abs(EYE_FOLLOW_SCALES[3].scale - 0.4) < 1e-5);
  assert.ok(Math.abs(EYE_FOLLOW_SCALES[4].scale - 0.45) < 1e-5);
});

it("builds the inner eye scale from degree times 0.25 times 0.2", () => {
  assert.equal(eyeDeformParam(1.3, 0.25, 1) * 0.2, 0.05 * 1.3);
  assert.equal(eyeInnerForwardScale(1.3), 1.065);
  assert.equal(eyeInnerForwardScale(0.65), 1.0325);
  assert.equal(eyeInnerForwardScale(-0.5), 0.975);
  assert.equal(eyeDeformParam(2, EYE_FOLLOW_SCALES[3].scale, 1), 2 * EYE_FOLLOW_SCALES[3].scale);
});

it("moves the inner point by param times the 0x102264080 constant", () => {
  const moved = eyeCall102264080Offset({ x: 4, y: 1 }, { x: 1, y: 1 }, 1);
  assert.ok(Math.abs(moved.x - (4 + 3 * EYE_CALL_102264080_MOVE)) < 1e-6);
  assert.equal(moved.y, 1);
  assert.ok(Math.abs(eyeCall102264080Param(1, 1) - EYE_FOLLOW_SCALES[1].scale * EYE_CALL_102264080_MOVE) < 1e-6);
});

it("uses the same 0.16 inner move for 0x102263790 with the 0.12 caller scale", () => {
  assert.ok(Math.abs(eyeCall102263790Param(1, 1) - EYE_FOLLOW_SCALES[0].scale * EYE_CALL_102264080_MOVE) < 1e-6);
  assert.ok(Math.abs(eyeCall102263790Param(1, 1) - eyeCall102264080Param(1, 1)) > 1e-4);
});

it("shifts the two eye centers along the unit vector between them", () => {
  const delta = eyeCenterDelta({ x: 0, y: 0 }, { x: 3, y: 0 }, 2, 4, 0.5, 0.25);
  assert.ok(Math.abs(delta.d38.x - -1) < 1e-12);
  assert.ok(Math.abs(delta.d38.y) < 1e-12);
  assert.ok(Math.abs(delta.d40.x - 1) < 1e-12);
  assert.ok(Math.abs(delta.d40.y) < 1e-12);
  assert.equal(eyeCall1022648c8Param(1, 1), EYE_FOLLOW_SCALES[3].scale);
  assert.throws(() => eyeCenterDelta({ x: 1, y: 1 }, { x: 1, y: 1 }, 1, 1, 1, 1), /center delta is zero/);
});

it("moves both centers along the scaled record direction", () => {
  const direction = eyeRecordDirection({ x: 2, y: 0 }, 0.5, { x: 1, y: 2 });
  assert.ok(Math.abs(direction.x) < 1e-12);
  assert.ok(Math.abs(direction.y - 1) < 1e-12);
  const delta = eyePositiveDelta(direction, 2, 4, 0.5, 0.25);
  assert.ok(Math.abs(delta.d38.y - 1) < 1e-12);
  assert.ok(Math.abs(delta.d40.y - 1) < 1e-12);
  assert.equal(eyeCall102264d80Param(1, 1), EYE_FOLLOW_SCALES[4].scale);
  assert.throws(() => eyeRecordDirection({ x: 2, y: 0 }, 1, { x: 2, y: 0 }), /direction is zero/);
});

it("rotates a point around the centre by the 0x1022644a8 angle", () => {
  const turned = eyeRotate({ x: 1, y: 0 }, { x: 0, y: 0 }, Math.PI / 2);
  assert.ok(Math.abs(turned.x) < 1e-12);
  assert.ok(Math.abs(turned.y - -1) < 1e-12);
  assert.deepEqual(eyeRotate({ x: 1, y: 2 }, { x: 3, y: 4 }, 0), { x: 1, y: 2 });
  assert.equal(eyeCall1022644a8Param(1, 1), EYE_FOLLOW_SCALES[2].scale);
});

it("stores the largest absolute eye degree after the pass", () => {
  assert.deepEqual(EYE_PASS_CALLS, ["0x10226341c", "0x102263790", "0x102264080", "0x1022644a8", "0x1022648c8", "0x102264d80"]);
  assert.equal(eyeDegreePeak([0, -1.3, 0.2, 0.4]), 1.3);
  assert.equal(eyeDegreePeak([]), 0);
});
