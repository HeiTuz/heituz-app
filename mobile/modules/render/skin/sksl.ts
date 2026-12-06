/**
 * V3 피부 패스의 SkSL(plan 8.2 V3). 정본 ui/src/lib/retouch/skinShaders.ts·
 * skinCombine.ts의 GLSL을 옮긴다. surface composite·ROI·surface blur는
 * skinSurfaceSksl.ts에 있다. 좌표 규약은 색감·변형 모듈과 같다: 자식 shader의
 * eval 좌표는 이미지 화소 좌표(텍셀 i는 eval(i + 0.5))이고 eval 결과는 정규화된
 * 0..1이다.
 *
 * 데스크톱과 다른 점은 두 가지다.
 * 1. uFlip: 데스크톱은 GL 프레임버퍼가 아래에서 위로 읽히는 것을 uFlip으로 되돌린다.
 *    Skia 이미지 좌표는 위에서 아래라 뒤집기가 없고, 이미지 공간 매핑(출력 행 r이
 *    이미지 행 r을 표본)은 같다.
 * 2. 파생 함수: sharpness compose의 fwidth는 vUv가 p에 대해 선형이라 0.25 /
 *    uOutSize로 정확히 같다.
 */

/** 정본 skinShaders.ts의 W(Rec. 709)와 skinMath.ts의 상수. */
const LUMA = [0.2126, 0.7152, 0.0722] as const;
const MIN_DETAIL_KEEP = 0.3;
const EDGE_LOW = 0.06;
const EDGE_HIGH = 0.16;
const TONE_STRENGTH = 0.85;
const TONE_LIMIT_LOW = 0.05;
const TONE_LIMIT_HIGH = 0.14;
const WRINKLE_MAX = 1 - MIN_DETAIL_KEEP;
const LINE_FLOOR = 0.003;
const LINE_RATIO_LOW = 0.34;
const LINE_RATIO_HIGH = 0.5;
const LINE_EDGE_LOW = 0.08;
const LINE_EDGE_HIGH = 0.18;
const SHINE_MAX = 0.85;
const SHINE_BASE = 0.0075;
const RADIANCE_BOOST = 0.12;
const ROSY_SHIFT = 0.06;
const ROSY_AXIS = [1, -LUMA[0] / LUMA[1], 0] as const;
const ROSY_NEUTRAL_RATIO = 1;
const ROSY_EXCESS_PER_SHIFT = 1 - ROSY_AXIS[1];
const ROSY_ROOM_DIVISOR = ROSY_EXCESS_PER_SHIFT - ROSY_NEUTRAL_RATIO * ROSY_AXIS[1];
const BAGS_STRENGTH = 0.9;
const IRIS_BRIGHTEN = 0.45;
const IRIS_CONTRAST = 0.35;
const IRIS_PIVOT = 0.2;
const WHITES_BRIGHTEN = 0.3;
const WHITES_CLEANSE = 0.9;
const TEETH_BRIGHTEN = 0.14;
const TEETH_DESATURATE = 0.6;
const LIP_DARKEN = 0.12;
const LIP_RED = 0.027;
const LIP_GREEN = -0.002;
const LIP_BLUE = -0.004;
const VEIN_LOW = 0.1;
const VEIN_HIGH = 0.16;
const EYE_BRIGHTEN = 0.2;
const EYE_DEEPEN = 0.15;
const EYE_WHITE_DESATURATE = 0.1;
const BLUR_TAPS = 12;

const f = (value: number) => value.toFixed(4);

/** 워프 맵 f32 디코드(warp/sksl.ts에서 옮긴 것, 실측 노트 포함). */
const MAP_FETCH = `
float f32FromBytes(float q0, float q1, float q2, float q3) {
  // 정규화 표본을 바이트 코드로 복원한 뒤, 전부 float 산술로 부호·지수·가수를 분해한다.
  float b0 = floor(q0 * 255.0 + 0.5);
  float b1 = floor(q1 * 255.0 + 0.5);
  float b2 = floor(q2 * 255.0 + 0.5);
  float b3 = floor(q3 * 255.0 + 0.5);
  float s = b3 >= 128.0 ? -1.0 : 1.0;
  float e = 2.0 * mod(b3, 128.0) + floor(b2 / 128.0);
  float m = b0 + 256.0 * b1 + 65536.0 * mod(b2, 128.0);
  // 지수는 차이 e-127만으로 잰다(2^127 나눗셈은 역수가 비정규 플러시로 0이 됐다).
  if (e == 0.0) return s * (m / 8388608.0) * exp2(-126.0);
  if (e == 255.0) return 0.0;
  return s * exp2(e - 127.0) * (1.0 + m / 8388608.0);
}

vec2 mapFetch(vec2 texel) {
  half4 p0 = uMap0.eval(texel + 0.5);
  half4 p1 = uMap1.eval(texel + 0.5);
  half4 p2 = uMap2.eval(texel + 0.5);
  return vec2(
    f32FromBytes(p0.r, p0.g, p0.b, p1.r),
    f32FromBytes(p1.g, p1.b, p2.r, p2.g)
  );
}
`;

/** 출력 uv에서 원본 uv로의 맵(정본 skinShaders.ts SOURCE_UV). */
const SOURCE_UV = `
vec2 sourceUv(vec2 uv) {
  vec2 pos = clamp(uv * uMapSize - 0.5, vec2(0.0), uMapSize - 1.0);
  vec2 lo = floor(pos);
  vec2 hi = min(lo + 1.0, uMapSize - 1.0);
  vec2 fx = fract(pos);
  vec2 a = mix(mapFetch(lo), mapFetch(vec2(hi.x, lo.y)), fx.x);
  vec2 b = mix(mapFetch(vec2(lo.x, hi.y)), mapFetch(hi), fx.x);
  return uv + mix(a, b, fx.y) - (pos + 0.5) / uMapSize;
}
`;

const MAP_UNIFORMS = "uniform shader uMap0;\nuniform shader uMap1;\nuniform shader uMap2;\nuniform float2 uMapSize;\n";

/** 정본 COPY_SOURCE: 모든 피부 패스가 그림 텍스처를 이 출력→원본 맵으로 읽는다. */
export function copySksl(withWarp: boolean): string {
  const head = "uniform shader uTex;\nuniform float2 uOutSize;\nuniform float2 uSize;\n";
  if (!withWarp) {
    return head + `
half4 main(float2 p) {
  return uTex.eval((p / uOutSize) * uSize);
}`;
  }
  return head + MAP_UNIFORMS + MAP_FETCH + SOURCE_UV + `
half4 main(float2 p) {
  return uTex.eval(sourceUv(p / uOutSize) * uSize);
}`;
}

/** 정본 BLUR_SOURCE: 한 방향 가우시안. uPremult는 입력을 피부 마스크로 가중한다. */
export const BLUR_SKSL = `
uniform shader uIn;
uniform shader uMask;
uniform float uPremult;
uniform float2 uDir;
uniform float uSigma;
uniform float2 uOutSize;
uniform float2 uInSize;
uniform float2 uMaskSize;
float4 fetch(float2 uv) {
  float4 c = float4(uIn.eval(uv * uInSize));
  if (uPremult == 1.0) {
    float m = float(uMask.eval(uv * uMaskSize).r);
    return float4(c.rgb * m, m);
  }
  return c;
}
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  float tapStep = max(0.5, uSigma * 2.4 / ${BLUR_TAPS.toFixed(1)});
  float4 acc = fetch(uv);
  float total = 1.0;
  for (int i = 1; i <= ${BLUR_TAPS}; i++) {
    float d = float(i) * tapStep;
    float wt = exp(-0.5 * d * d / (uSigma * uSigma));
    acc += wt * (fetch(uv + uDir * d) + fetch(uv - uDir * d));
    total += 2.0 * wt;
  }
  return half4(acc / total);
}`;

/** 정본 SHARPNESS_GUIDE_SOURCE: 밴드 격자의 9탭 가우시안. */
export const SHARPNESS_GUIDE_SKSL = `
uniform shader uBase;
uniform float2 uStep;
uniform float2 uOutSize;
uniform float2 uBaseSize;
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  float3 total = float3(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      float weight = (x == 0 ? 0.5 : 0.25) * (y == 0 ? 0.5 : 0.25);
      total += float3(uBase.eval((uv + float2(float(x), float(y)) * uStep) * uBaseSize).rgb) * weight;
    }
  }
  float alpha = float(uBase.eval(uv * uBaseSize).a);
  return half4(half3(total), half(alpha));
}`;

/**
 * 정본 SHARPNESS_COMPOSE_SOURCE. vUv가 선형이라 데스크톱 fwidth(vUv) * 0.25는
 * 0.25 / uOutSize로 정확히 같다. 데스크톱의 k 루프(k % 2, k < 2)는 SkSL이 %를
 * 거부하므로 같은 네 오프셋((-1,-1) (1,-1) (-1,1) (1,1))으로 펼쳤고, tanh는
 * 오버로드가 없어 성분별로 펼쳤다(측정: 실기 컴파일 오류
 * /tmp/heituz-m1-render/metro-v3-rebuilt.log 2026-11-27). 이 빌드는 스칼라 tanh도
 * 없으므로 부호·exp 수식으로 바꾼다: tanh(x) = sign(x) * (1 - 2/(exp(2|x|)+1)).
 * 큰 |x|에서 exp가 inf로 가도 2/inf는 0이라 수렴이 안정하고 데스크톱 tanh와
 * float 반올림 차이만 난다.
 */
export const SHARPNESS_COMPOSE_SKSL = `
uniform shader uS;
uniform shader uBase;
uniform shader uBlur;
uniform shader uMask;
uniform float uAmount;
uniform float2 uOutSize;
uniform float2 uSSize;
uniform float2 uBaseSize;
uniform float2 uBlurSize;
uniform float2 uMaskSize;
float tanhStable(float x) {
  // tanh(x) = sign(x) * (1 - 2/(exp(2|x|)+1)). exp 오버플로는 2/inf=0으로 수렴한다.
  float e = exp2(2.0 * abs(x) * 1.4426950408889634);
  float t = 1.0 - 2.0 / (e + 1.0);
  return x < 0.0 ? -t : t;
}
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  float4 source = float4(uS.eval(uv * uSSize));
  float weight = clamp(uAmount * float(uMask.eval(uv * uMaskSize).r), 0.0, 1.0);
  float2 foot = 0.25 / uOutSize;
  float3 detail = float3(0.0);
  float2 at = uv - foot;
  detail += 0.25 * (float3(uBase.eval(at * uBaseSize).rgb) - float3(uBlur.eval(at * uBlurSize).rgb));
  at = uv + float2(foot.x, -foot.y);
  detail += 0.25 * (float3(uBase.eval(at * uBaseSize).rgb) - float3(uBlur.eval(at * uBlurSize).rgb));
  at = uv + float2(-foot.x, foot.y);
  detail += 0.25 * (float3(uBase.eval(at * uBaseSize).rgb) - float3(uBlur.eval(at * uBlurSize).rgb));
  at = uv + foot;
  detail += 0.25 * (float3(uBase.eval(at * uBaseSize).rgb) - float3(uBlur.eval(at * uBlurSize).rgb));
  float3 limited = ${f(0.06)} * float3(tanhStable(detail.r / ${f(0.06)}), tanhStable(detail.g / ${f(0.06)}), tanhStable(detail.b / ${f(0.06)}));
  float3 enhanced = clamp(float3(source.rgb) + ${f(1.2)} * limited, 0.0, 1.0);
  return half4(half3(mix(float3(source.rgb), enhanced, weight)), source.a);
}`;

const COMBINE_COMMON = `
float luma(float3 c) { return dot(c, W); }
float lineSignal(float4 r) {
  float4 a = abs(r);
  float peak = max(max(a.x, a.y), max(a.z, a.w));
  if (peak < ${f(LINE_FLOOR)}) return 0.0;
  float line = a.x == peak ? r.x : (a.y == peak ? r.y : (a.z == peak ? r.z : r.w));
  float direction = smoothstep(${f(LINE_RATIO_LOW)}, ${f(LINE_RATIO_HIGH)}, peak / (a.x + a.y + a.z + a.w));
  return line * direction * (1.0 - smoothstep(${f(LINE_EDGE_LOW)}, ${f(LINE_EDGE_HIGH)}, peak));
}
`;

const COMBINE_UNIFORMS = `
uniform shader uS;
uniform shader uB1;
uniform shader uB2;
uniform shader uM;
uniform shader uMA;
uniform shader uF;
uniform shader uFA;
uniform shader uM2;
uniform shader uM2A;
uniform shader uM3;
uniform shader uM3A;
uniform shader uL;
uniform float2 uOutSize;
uniform float2 uBlurSize;
uniform float2 uPlaneSize;
uniform float uSmooth;
uniform float uTone;
uniform float uEyes;
uniform float uCircles;
uniform float uTeeth;
uniform float uTeethD;
uniform float uBags;
uniform float uShine;
uniform float uRadiance;
uniform float uRosy;
uniform float uIris;
uniform float uWhites;
uniform float uCleanse;
uniform float uForehead;
uniform float uGlabella;
uniform float uCrow;
uniform float uSmile;
uniform float uMarion;
uniform float uLips;
uniform float uLipMakeup;
uniform float uCircleRatio;
uniform float3 uMean;
const float3 W = float3(${LUMA.map(f).join(', ')});
`;

/**
 * 정본 COMBINE_SOURCE. uL은 주름 방향 응답 텍스처인데 이번 범위의 7키는 주름
 * 슬라이더를 받지 않으므로 읽히지 않는다(받으면 1×1 회색 더미가 들어가고
 * lineSignal은 0이 된다).
 */

/** combine main의 표본부: 자식 읽기와 알파 평면 복원까지. suv는 워프 표본식이다. */
function combineMainSample(suv: string): string {
  return `
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  float2 suv = ${suv};
  float4 s = float4(uS.eval(uv * uOutSize));
  float3 c = float3(s.rgb);
  float4 m = float4(uM.eval(uv * uOutSize));
  float4 m2 = float4(uM2.eval(suv * uPlaneSize));
  float4 m3 = float4(uM3.eval(suv * uPlaneSize));
  float3 b1 = float3(uB1.eval(uv * uBlurSize).rgb);
  float4 fix = float4(uF.eval(suv * uPlaneSize));
  // 알파 채널은 프리멀티플라이 회피를 위해 떼어 낸 회색 평면(skinPlaneBytes.ts splitPlaneBytes)에서 읽는다.
  m.a = float(uMA.eval(uv * uOutSize).r);
  m2.a = float(uM2A.eval(suv * uPlaneSize).r);
  m3.a = float(uM3A.eval(suv * uPlaneSize).r);
  fix.a = float(uFA.eval(suv * uPlaneSize).r);
`;
}

/** combine main의 주름·smooth·tone·shine까지. */
function combineMainDetail(): string {
  return `  c = mix(c, float3(fix.rgb) + (c - b1) * 0.4, fix.a);
  float wrinkle = max(max(uForehead * m2.r, uGlabella * m2.g), max(max(uCrow * m2.b, uSmile * m2.a), max(uMarion * m3.r, uLips * m3.g)));
  if (wrinkle > 0.0) c -= lineSignal((float4(uL.eval(uv * uOutSize)) - 0.5) / 4.0) * ${f(WRINKLE_MAX)} * wrinkle;
  if (uSmooth > 0.0) {
    float3 detail = c - b1;
    float keep = 1.0 - (1.0 - ${f(MIN_DETAIL_KEEP)}) * uSmooth;
    float edge = smoothstep(${f(EDGE_LOW)}, ${f(EDGE_HIGH)}, abs(luma(detail)));
    keep = keep + (1.0 - keep) * edge;
    c = mix(c, b1 + detail * keep, m.r);
  }
  float4 big = float4(uB2.eval(uv * uBlurSize));
  float3 area = big.a > 0.02 ? float3(big.rgb) / big.a : c;
  if (uTone > 0.0) {
    float3 shift = (area - float3(luma(area))) - (uMean - float3(luma(uMean)));
    float real = smoothstep(${f(TONE_LIMIT_LOW)}, ${f(TONE_LIMIT_HIGH)}, length(shift));
    c -= shift * uTone * ${f(TONE_STRENGTH)} * m.r * (1.0 - real);
  }
  if (uShine > 0.0) {
    float y = luma(c);
    float top = max(c.r, max(c.g, c.b));
    float sat = (top - min(c.r, min(c.g, c.b))) / max(top, 0.001);
    float spot = smoothstep(0.03, 0.1, y - luma(area)) * (1.0 - smoothstep(0.3, 0.5, sat)) * smoothstep(0.5, 0.65, y);
    c -= (y - luma(area)) * uShine * m.r * spot * ${f(SHINE_MAX)};
    c *= 1.0 - ${f(SHINE_BASE)} * uShine * m.r;
  }
`;
}

/** combine main의 뒷부분(bags·rosy·eyes·iris·whites·teeth·lip). */
function combineMainTail(): string {
  return `  if (uBags > 0.0) c *= 1.0 + (clamp(luma(area) / max(luma(b1), 0.02), 0.75, 1.35) - 1.0) * uBags * ${f(BAGS_STRENGTH)} * m.b;
  c *= 1.0 + uCircleRatio * uCircles * m.b;
  c = min(c * (1.0 + ${f(RADIANCE_BOOST)} * uRadiance * m.r), 1.0);
  float rosyRoom = max(c.r - c.g - ${f(ROSY_NEUTRAL_RATIO)} * max(c.g - c.b, 0.0), 0.0) / ${f(ROSY_ROOM_DIVISOR)};
  c = clamp(c + float3(${ROSY_AXIS.map(f).join(', ')}) * max(${f(ROSY_SHIFT)} * uRosy * m.r, -rosyRoom), 0.0, 1.0);
  float y = luma(c);
  float e = uEyes * m.g;
  float desat = 1.0 - ${f(EYE_WHITE_DESATURATE)} * e * smoothstep(0.45, 0.75, y);
  float lift = y * e * (${f(EYE_BRIGHTEN)} - ${f(EYE_DEEPEN)} * (1.0 - smoothstep(0.05, 0.15, y)));
  float3 eyed = min(float3(y) + (c - float3(y)) * desat + lift, 1.0);
  c = uEyes > 0.0 ? eyed : c;
  float id = uIris * m3.b;
  float irisY = luma(c);
  c = clamp(c + (((irisY - ${f(IRIS_PIVOT)}) * (1.0 + ${f(IRIS_CONTRAST)} * id) + ${f(IRIS_PIVOT)}) * (1.0 + ${f(IRIS_BRIGHTEN)} * id) - irisY), 0.0, 1.0);
  float wk = uWhites * m3.a * smoothstep(0.35, 0.7, luma(c)) * ${f(WHITES_BRIGHTEN)};
  c += (1.0 - c) * wk;
  float red = c.r - c.g;
  float cut = uCleanse * m3.a * ${f(WHITES_CLEANSE)} * smoothstep(${f(VEIN_LOW)}, ${f(VEIN_HIGH)}, red) * red;
  c += float3(cut * ${f(LUMA[0])} - cut, cut * ${f(LUMA[0])}, cut * ${f(LUMA[0])});
  if (uTeeth > 0.0 || uTeethD > 0.0) {
    float yt = luma(c);
    float toothy = smoothstep(0.3, 0.5, yt) * (1.0 - smoothstep(0.1, 0.25, c.r - c.g));
    c = (float3(yt) + (c - float3(yt)) * (1.0 - ${f(TEETH_DESATURATE)} * uTeethD * m.a * toothy)) * (1.0 + ${f(TEETH_BRIGHTEN)} * uTeeth * m.a * toothy);
  }
  float lip = uLipMakeup * m3.g;
  if (lip > 0.0) c = clamp(c + lip * (float3(${[LIP_RED, LIP_GREEN, LIP_BLUE].map(f).join(', ')}) - ${f(LIP_DARKEN)} * luma(c)), 0.0, 1.0);
  return half4(half3(clamp(c, 0.0, 1.0)), s.a);
}`;
}

export function combineSksl(withWarp: boolean): string {
  const source = withWarp ? MAP_UNIFORMS + MAP_FETCH + SOURCE_UV : "";
  const suv = withWarp ? "sourceUv(uv)" : "uv";
  return COMBINE_UNIFORMS + source + COMBINE_COMMON + combineMainSample(suv) + combineMainDetail() + combineMainTail();
}
