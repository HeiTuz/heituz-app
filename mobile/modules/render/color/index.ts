/**
 * mobile/modules/render/color — M1 V1 색감(plan 8.2 V1).
 * 색 슬라이더 4개(밝기·대비·채도·색온도), 자동 색감 후보 값, 룩 LUT, levels 표를
 * Skia SkSL로 그린다. 앱 쪽 진입점은 mobile/engine-harness/autoRenderProbe.ts다.
 *
 * 하니스 진입점에서의 호출 예시:
 *
 *   import {
 *     autoColor, AUTO_COLOR_CASES,
 *     bakeLevelsTablePlanes,
 *     COLOR_CASES, caseSourceRgba, caseSourceSrgb,
 *     colorParamsForSliders, lookStateFor,
 *     makeLutImage, makeTableImages, referencePixels, renderColorPass,
 *   } from "../../modules/render/color";
 *   import { compareRenderWithDeltaE00 } from 비교기(scripts/retouch-golden/ciede2000.mjs 소유);
 *
 *   // 수동 색감: 슬라이더 → 레시피 color → SkSL 렌더
 *   const params = colorParamsForSliders({ brightness: 0, contrast: 40, saturation: 0, temperature: 50 });
 *   const look = lookStateFor(filterSelection, hasLookData); // 룩이 없으면 { lutMax: -1, strength: 0 }
 *   const tables = makeTableImages(bakeLevelsTablePlanes(recipe.levels.rgb)); // levels 표(항등이면 null도 가능)
 *   const render = renderColorPass({ source, params, look, lut: 룩 이미지(look.lutMax >= 0일 때), tables });
 *
 *   // 자동 색감: 후보는 명시적 인자(Q38 전). 512 축소본은 화면 쪽에서 만든다.
 *   const auto = autoColor({ rgba: 축소본RGBA, width, height }, "grayworld"); // 또는 "levels"
 *   // combo는 웹 renderDriver.mjs comboLevels 계약대로 grayworld 렌더 소형본(장변 1024)의
 *   // RGBA를 grayWorldRenderRgba로 넣고, 거기서 levels를 다시 잰다.
 *   const combo = autoColor({ rgba: 축소본RGBA, grayWorldRenderRgba: 소형렌더RGBA, width, height }, "combo");
 *
 *   // 렌더 기준: 기대값은 이 모듈의 CPU 기준(referencePixels), 색차 판정은 비교기가 한다.
 *   const expected = referencePixels(sourceRgba, params, bakeLevelsTablePlanes(recipe.levels.rgb), lutBytes, look.strength);
 *   compareRenderWithDeltaE00(render.pixels, expected); // ΔE00 평균 0.5 이하, 최대 2 이하
 */
export * from "./colorParams";
export * from "./lookLut";
export * from "./lookCatalog";
export * from "./autoColor";
export * from "./autoInput";
export * from "./tableLut";
export * from "./sksl";
export * from "./renderColor";
export * from "./referencePixel";
export * from "./cases";
