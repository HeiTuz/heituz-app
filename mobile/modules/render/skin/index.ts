/**
 * mobile/modules/render/skin — M1 V3 피부 7키 패스(plan 8.2 V3).
 * 정본 ui/src/lib/retouch/skin*의 smooth·texture·sharpness·shine·eyeBrightness·
 * whitesCleanse·lipMakeup을 Skia SkSL 다중 패스로 그린다. S1 분석 자리 결정과
 * 분리돼 있고, 분석 팩(채널·플레인·texture)을 받아 합성한다.
 *
 * 사용 경로는 사진 원본 → 검출·분석(analyzeSkin) → renderSkinPass다. 기준 판정
 * 사례 38건과 비교는 하니스(mobile/engine-harness)가 읽는다.
 */
export * from './renderSkin';
export * from './skinPlaneBytes';
export * from './skinPack';
export * from './skinPoreMaterial';
export * from './skinRecipe';
export * from './skinSharpness';
export * from './skinSurfaceSksl';
export * from './sksl';
export * from './skinTexturePack';
