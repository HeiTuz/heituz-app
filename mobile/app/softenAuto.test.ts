import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutoColorResult } from "../modules/render/color/autoColor";
import { softenAutoResult } from "../modules/render/color/softenAuto";

const withGamma = (gamma: number): AutoColorResult => ({
  color: {}, sliders: null, diag: {},
  levelsRgb: { inBlack: 0.02, gamma, inWhite: 0.98, outBlack: 0, outWhite: 1 },
});

test("levels 감마는 밝히는 쪽만 남기고 밝은 사진을 어둡게 하는 쪽은 1로 막는다", () => {
  assert.equal(softenAutoResult(withGamma(0.6)).levelsRgb?.gamma, 1);
  assert.ok((softenAutoResult(withGamma(1.6)).levelsRgb?.gamma ?? 0) > 1);
});
