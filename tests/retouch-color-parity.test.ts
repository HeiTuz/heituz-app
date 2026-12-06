import assert from "node:assert/strict";
import { test } from "node:test";
import { referencePixel as mobileReference } from "../mobile/modules/render/color/referencePixel";
import type { ColorParams } from "../mobile/modules/render/color/colorParams";
import { bakeLevelsTablePlanes } from "../mobile/modules/render/color/tableLut";
import { referencePixel as desktopReference } from "../ui/src/lib/retouch/lutBake";
import { DEFAULT_RECIPE, withColor, withLevels } from "../ui/src/lib/retouch/recipe";

const GRID = 17;
const LEVELS = [-100, -50, 0, 50, 100];
const NEUTRAL: ColorParams = { temperature: 0, tint: 0, exposure: 0, contrast: 0, brightness: 0, saturation: 0 };

/** Slider combinations: each slider alone at every level, then fixed mixes; tint and exposure are desktop-only sliders the recipe still carries. */
function combos(): ColorParams[] {
  const out: ColorParams[] = [NEUTRAL];
  for (const key of Object.keys(NEUTRAL) as Array<keyof ColorParams>) {
    for (const v of LEVELS) if (v !== 0) out.push({ ...NEUTRAL, [key]: key === "exposure" ? v / 50 : v });
  }
  for (const a of [-100, -50, 50, 100]) for (const b of [-100, -50, 50, 100]) {
    out.push({ ...NEUTRAL, brightness: a, contrast: b, saturation: -a / 2, temperature: b / 2 });
    out.push({ ...NEUTRAL, brightness: a, saturation: b, temperature: -b, tint: a / 2, exposure: a / 100 });
  }
  return out;
}

/** Max per-channel absolute difference (0..1 scale) over the 17^3 grid for one parameter set. */
function maxChannelDiff(params: ColorParams): number {
  const recipe = withColor(DEFAULT_RECIPE, params);
  let max = 0;
  for (let r = 0; r < GRID; r += 1) for (let g = 0; g < GRID; g += 1) for (let b = 0; b < GRID; b += 1) {
    const rgb: [number, number, number] = [r / (GRID - 1), g / (GRID - 1), b / (GRID - 1)];
    const m = mobileReference(rgb, params, null, null, 0), d = desktopReference(rgb, recipe);
    for (let c = 0; c < 3; c += 1) max = Math.max(max, Math.abs(m[c] - d[c]));
  }
  return max;
}

// Measured 2026-12-01: preLutPixel is bit-identical. The full referencePixel differs by at most 7.9e-5 (0.02 of an 8-bit step), only on
// near-black pixels: desktop collapses a pixel whose luma is <= 1e-5 to grey (lutBake.ts luma step), mobile keeps its colour.
// The limit is the current gap, so this test only catches the formulas drifting further apart.
const LIMIT = 1e-4;

test("mobile and desktop colour reference agree on the 17^3 grid across slider combinations", () => {
  let worst = 0;
  for (const params of combos()) worst = Math.max(worst, maxChannelDiff(params));
  assert.ok(worst <= LIMIT, `diff ${worst}`);
});

// 자동 levels(앱 bakeLevelsTablePlanes 표 대 데스크톱 withLevels)를 같은 격자에서 대조한다. 색 슬라이더는 항등이다.
// 2026-12-01 측정 최대 차이 7.6e-6(8비트 한 칸의 0.002배)이고 한계는 위 LIMIT과 같다.
const LEVELS_SETS = [
  { inBlack: 0.02, gamma: 1.1, inWhite: 0.97, outBlack: 0, outWhite: 1 },
  { inBlack: 0.05, gamma: 0.7, inWhite: 1, outBlack: 0.02, outWhite: 0.95 },
  { inBlack: 0, gamma: 1.6, inWhite: 0.9, outBlack: 0, outWhite: 1 },
  { inBlack: 0.1, gamma: 1, inWhite: 0.8, outBlack: 0.05, outWhite: 0.9 },
];

function maxLevelsDiff(levels: (typeof LEVELS_SETS)[number]): number {
  const recipe = withLevels(DEFAULT_RECIPE, "rgb", levels);
  const planes = bakeLevelsTablePlanes(levels);
  let max = 0;
  for (let r = 0; r < GRID; r += 1) for (let g = 0; g < GRID; g += 1) for (let b = 0; b < GRID; b += 1) {
    const rgb: [number, number, number] = [r / (GRID - 1), g / (GRID - 1), b / (GRID - 1)];
    const m = mobileReference(rgb, NEUTRAL, planes, null, 0), d = desktopReference(rgb, recipe);
    for (let c = 0; c < 3; c += 1) max = Math.max(max, Math.abs(m[c] - d[c]));
  }
  return max;
}

test("mobile levels table and desktop withLevels agree on the 17^3 grid", () => {
  const worst = Math.max(...LEVELS_SETS.map(maxLevelsDiff));
  assert.ok(worst <= LIMIT, `diff ${worst}`);
});
