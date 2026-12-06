import assert from "node:assert/strict";
import { it } from "node:test";
import {
  EYE_PLUS50_DEFAULT_SCALE,
  EXPANDED_TO_RAW,
  eyeWholeDegree,
  eyeWholeScale,
  faceWidthPointCount,
  flagDegree,
  legLengthStretch,
  legLengthStretchFromSlider,
  legSegmentContribution,
  mean12,
  mixOffset,
  roiAxis,
  ROI_X_OFFSETS,
  waistChain,
  WAIST_CHAIN_A,
  piecewiseDegree,
} from "../ui/src/lib/retouch/referenceRanges.ts";

it("keeps a parameter outside the range unchanged", () => {
  assert.equal(piecewiseDegree(1.4, [0, 1], [1, 1.255]), 1.4);
  assert.equal(piecewiseDegree(-0.2, [0, 0.5, 1], [0.6, 0, -0.6]), -0.2);
});

it("maps the confirmed flag ranges", () => {
  assert.equal(flagDegree(401, 0), 0.6);
  assert.equal(flagDegree(401, 0.5), 0);
  assert.equal(flagDegree(409, 1), -0.6);
  assert.equal(flagDegree(407, 1), 1.255);
  assert.equal(flagDegree(8050, 0), -1);
  assert.equal(flagDegree(8050, 1), 1.3);
  assert.equal(flagDegree(30074, 1), -1);
  assert.equal(flagDegree(405, 0), 2);
});

it("uses the default eye scale at slider +50", () => {
  const degree = eyeWholeDegree(0.5);
  assert.equal(degree, 0.65);
  assert.equal(eyeWholeScale(degree), EYE_PLUS50_DEFAULT_SCALE);
  assert.equal(eyeWholeDegree(-1), -1);
  assert.equal(eyeWholeDegree(1), 1.3);
});

it("drops a short leg segment and stretches from degree minus one", () => {
  assert.equal(legSegmentContribution(0.35, 1, 20, 100), 0);
  assert.equal(legSegmentContribution(0.35, 1, 30, 100), 0.35);
  assert.equal(legSegmentContribution(1, 0.8, 40, 100), 0.8);
  assert.equal(legLengthStretch(flagDegree(407, 1)), flagDegree(407, 1) - 1);
  assert.equal(legLengthStretch(1), 0);
  assert.equal(legLengthStretchFromSlider(0), 0);
  assert.equal(legLengthStretchFromSlider(-0.15), 0);
  assert.equal(legLengthStretchFromSlider(1), flagDegree(407, 1) - 1);
});

it("mixes waist offsets and averages twelve roi samples", () => {
  assert.equal(mixOffset(10, 0), 8);
  assert.equal(mean12(Array.from({ length: 12 }, () => 1)), 0.083333336 * 12);
  assert.equal(faceWidthPointCount(), 27);
  assert.equal(EXPANDED_TO_RAW[165], 159);
  assert.equal(EXPANDED_TO_RAW[125], 119);
  assert.equal(EXPANDED_TO_RAW[28], undefined);
  const record = Array.from({ length: ROI_X_OFFSETS[ROI_X_OFFSETS.length - 1] / 4 + 2 }, () => 2);
  assert.equal(roiAxis(record, ROI_X_OFFSETS), mean12(Array.from({ length: 12 }, () => 2)));
  record[0x38 / 4] = 10;
  record[0x3c / 4] = 4;
  record[0x40 / 4] = 0;
  record[0x44 / 4] = 0;
  const first = waistChain(record, WAIST_CHAIN_A)[0];
  assert.equal(first.x, 8);
  assert.equal(first.y, 3.2);
});
