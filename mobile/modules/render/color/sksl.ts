/**
 * V1 색감 패스의 SkSL 런타임 셰이더(plan 8.2 V1). 정본 shaders.ts의 colorStage·tableStage와
 * filterLut.ts의 3D LUT 표본을 옮긴다. 자식 좌표 공간은 이미지 화소 좌표라 텍셀 i는
 * eval(i + 0.5)로 읽는다(warp 모듈 sksl.ts와 같은 규약). children 순서는 선언 순서다.
 * mix의 bool 벡터 대신 step 마스크를 쓴다(GLSL의 bool 선택 mix를 SkSL이 보장하지 않는다).
 * 표 단계는 룩 뒤에 온다(엔진 순서: color → filter → tables).
 */

import type { SkImage, SkRuntimeEffect } from "@shopify/react-native-skia";
import {
  brightnessExponent,
  contrastExponent,
  wbGains,
  type ColorParams,
} from "./colorParams";
import { LUT_SIZE } from "./lookLut";
import { TABLE_LUT_SIZE } from "./tableLut";

/** ui/src/lib/retouch/filterRecipe.ts의 FilterSelection과 같은 모양이다. */
export interface FilterSelection {
  id: string | null;
  strength: number;
  rgba: string | null;
}

/** 룩 상태. lutMax = LUT 크기 - 1이고 룩이 없으면 -1이다. strength는 0..1이다. */
export interface LookState {
  lutMax: number;
  strength: number;
}

/** levels 표 상태. hi·lo는 평면 이미지(앱에서 makeTableImages로 만든다), max는 칸 수 - 1이다. */
export interface TablesState {
  hi: SkImage;
  lo: SkImage;
  max: number;
}

/**
 * 레시피 filter에서 룩 상태를 만든다. hasLookData는 앱이 실제 LUT 데이터
 * (decode한 RGBA8 계층)를 가지고 있는지 알려 준다. ED-3대로 준비된 룩이 없으면
 * 룩 줄을 숨기는 것은 화면 쪽 몫이다.
 */
export function lookStateFor(filter: FilterSelection, hasLookData: boolean): LookState {
  const active = hasLookData && filter.id !== null && filter.rgba !== null;
  const strength = active ? Math.min(100, Math.max(0, filter.strength)) / 100 : 0;
  return { lutMax: strength > 0 ? LUT_SIZE - 1 : -1, strength };
}

const COLOR_STAGE_SKSL = `
float3 toLinear(float3 c) {
  float3 hi = pow((c + 0.055) / 1.055, float3(2.4));
  float3 lo = c / 12.92;
  return mix(lo, hi, step(float3(0.04045), c));
}
float3 toSrgb(float3 c) {
  float3 hi = 1.055 * pow(c, float3(1.0 / 2.4)) - 0.055;
  float3 lo = c * 12.92;
  return mix(lo, hi, step(float3(0.0031308), c));
}
float3 colorStage(float3 srgb) {
  float3 c = toSrgb(clamp(toLinear(srgb) * uGain, 0.0, 1.0));
  float3 high = pow(c, float3(uTone.x));
  c = high / (high + pow(1.0 - c, float3(uTone.x)));
  c = pow(c, float3(uTone.y));
  float y = dot(c, W);
  return clamp(y + (c - y) * uTone.z, 0.0, 1.0);
}`;

const LOOK_STAGE_SKSL = `
float3 lutTap(float x, float y) {
  half4 t = uLut.eval(float2(x, y));
  return float3(t.r, t.g, t.b);
}
float lutRow(float b, float g) {
  return b * (uLutMax + 1.0) + g + 0.5;
}
// filterLut.layerIndexFor 레이아웃(행 = b*size + g, 열 = r)의 삼선형 8탭이다.
float3 lutSample(float3 c) {
  float3 p = clamp(c, 0.0, 1.0) * uLutMax;
  float3 lo = floor(min(p, uLutMax - 1.0));
  float3 hi = min(lo + 1.0, uLutMax);
  float3 f = p - lo;
  float x0 = lo.x + 0.5;
  float x1 = hi.x + 0.5;
  float y0 = lutRow(lo.z, lo.y);
  float y1 = lutRow(lo.z, hi.y);
  float y2 = lutRow(hi.z, lo.y);
  float y3 = lutRow(hi.z, hi.y);
  float3 a = mix(lutTap(x0, y0), lutTap(x1, y0), f.x);
  float3 b = mix(lutTap(x0, y1), lutTap(x1, y1), f.x);
  float3 d = mix(lutTap(x0, y2), lutTap(x1, y2), f.x);
  float3 e = mix(lutTap(x0, y3), lutTap(x1, y3), f.x);
  return mix(mix(a, b, f.y), mix(d, e, f.y), f.z);
}
float3 lookStage(float3 c) {
  if (uLutMax < 0.0 || uLookStrength <= 0.0) return c;
  return mix(c, lutSample(c), uLookStrength);
}`;

/**
 * levels 표 단계. 표 값은 16비트 두 평면(hi·lo)의 r채널 하나에만 담겨 있고
 * (tableLut.ts 계약, g·b는 0), 세 입력 lookup이 같은 r채널 값을 쓴다.
 * 재구성은 (hi × 256 + lo) / 257이다. 255 × 257 = 65535라 정규화된 바이트 값
 * 조합이 원래 고정소수와 같다.
 */
const TABLE_STAGE_SKSL = `
float3 tableTap(float i) {
  half4 h = uTablesHi.eval(float2(i + 0.5, 0.5));
  half4 l = uTablesLo.eval(float2(i + 0.5, 0.5));
  float v = (float(h.r) * 256.0 + float(l.r)) / 257.0;
  return float3(v, v, v);
}
float3 lutAt(float x) {
  float f = clamp(x, 0.0, 1.0) * uTablesMax;
  float i0 = floor(f);
  float i1 = min(i0 + 1.0, uTablesMax);
  return mix(tableTap(i0), tableTap(i1), f - i0);
}
float3 tableStage(float3 c) {
  return float3(lutAt(c.r).r, lutAt(c.g).g, lutAt(c.b).b);
}`;

const MAIN_SKSL = `
half4 main(float2 p) {
  half4 s = uSrc.eval(p);
  float3 c = colorStage(float3(s.rgb));
  c = lookStage(c);
  c = tableStage(c);
  return half4(half3(c), s.a);
}`;

const MAIN_NO_LOOK_SKSL = `
half4 main(float2 p) {
  half4 s = uSrc.eval(p);
  float3 c = colorStage(float3(s.rgb));
  c = tableStage(c);
  return half4(half3(c), s.a);
}`;

const MAIN_NO_TABLES_SKSL = `
half4 main(float2 p) {
  half4 s = uSrc.eval(p);
  float3 c = colorStage(float3(s.rgb));
  c = lookStage(c);
  return half4(half3(c), s.a);
}`;

const MAIN_PLAIN_SKSL = `
half4 main(float2 p) {
  half4 s = uSrc.eval(p);
  if (s.a <= 0.0) return half4(0.0);
  float3 c = colorStage(clamp(float3(s.rgb) / float(s.a), 0.0, 1.0));
  return half4(half3(c * float(s.a)), s.a);
}`;

const HEADERS = {
  src: "uniform shader uSrc;\nuniform float3 uGain;\nuniform float3 uTone;\nconst float3 W = float3(0.2126, 0.7152, 0.0722);\n",
  look: "uniform shader uLut;\nuniform float uLutMax;\nuniform float uLookStrength;\n",
  tables: "uniform shader uTablesHi;\nuniform shader uTablesLo;\nuniform float uTablesMax;\n",
};

/** 룩·표 사용 여부에 따른 4가지 셰이더 원문. children은 [uSrc, (uLut), (uTablesHi, uTablesLo)] 순서다. */
export function colorSksl(withLook: boolean, withTables: boolean): string {
  const parts = [HEADERS.src];
  if (withLook) parts.push(HEADERS.look);
  if (withTables) parts.push(HEADERS.tables);
  parts.push(COLOR_STAGE_SKSL);
  if (withLook) parts.push(LOOK_STAGE_SKSL);
  if (withTables) parts.push(TABLE_STAGE_SKSL);
  parts.push(
    withLook && withTables ? MAIN_SKSL : withLook ? MAIN_NO_TABLES_SKSL : withTables ? MAIN_NO_LOOK_SKSL : MAIN_PLAIN_SKSL,
  );
  return parts.join("\n");
}

/** 룩 LUT와 levels 표를 모두 쓰는 판(children은 [uSrc, uLut, uTablesHi, uTablesLo]). */
export const COLOR_SKSL = colorSksl(true, true);

/** 룩만 있고 표가 없는 판(children은 [uSrc, uLut]). */
export const COLOR_LOOK_ONLY_SKSL = colorSksl(true, false);

/** 표만 있고 룩이 없는 판(children은 [uSrc, uTablesHi, uTablesLo]). */
export const COLOR_TABLES_SKSL = colorSksl(false, true);

/** 룩 없는 색감 전용 판(children은 [uSrc]). 룩이 꺼졌을 때 자식 슬롯을 비우지 않는다. */
export const COLOR_PLAIN_SKSL = colorSksl(false, false);

export function colorRgbUniforms(params: ColorParams) {
  const gains = wbGains(params.temperature, params.tint);
  const stops = 2 ** params.exposure;
  return {
    uGain: [gains[0] * stops, gains[1] * stops, gains[2] * stops],
    uTone: [
      contrastExponent(params.contrast),
      brightnessExponent(params.brightness),
      1 + params.saturation / 100,
    ],
  };
}

/**
 * 유니폼 배열. getUniformName·getUniform의 slot으로 채우므로 셰이더 선언 순서에
 * 의존하지 않는다. 목록 밖 이름은 오타로 본다. 유니폼 값은 colorMath.ts·lutBake.ts의
 * 식과 같다.
 */
export function colorUniforms(
  effect: SkRuntimeEffect,
  params: ColorParams,
  look: LookState,
  tables: TablesState | null,
): number[] {
  const named: Record<string, number[]> = {
    ...colorRgbUniforms(params),
    uLutMax: [look.lutMax],
    uLookStrength: [look.strength],
    uTablesMax: [tables ? tables.max : TABLE_LUT_SIZE - 1],
  };
  const out = new Array<number>(effect.getUniformFloatCount()).fill(0);
  for (let i = 0; i < effect.getUniformCount(); i += 1) {
    const uniform = effect.getUniform(i);
    const values = named[effect.getUniformName(i)];
    if (!values) throw new Error("알 수 없는 셰이더 uniform " + effect.getUniformName(i));
    const width = uniform.columns * uniform.rows;
    for (let k = 0; k < values.length && k < width; k += 1) out[uniform.slot + k] = values[k];
  }
  return out;
}
