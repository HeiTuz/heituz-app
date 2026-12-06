/**
 * texture 얼굴 팩의 ROI·surface blur·surface composite SkSL(plan 8.2 V3). 정본
 * ui/src/lib/retouch/skinSurfaceRegion.ts·skinSurface.ts·
 * skinSurfaceCompositeShader.ts의 GLSL을 옮긴다. blend는 luma-normal(음수)과
 * luma-overlay(양수)만 쓴다(gray-curve는 별도 gloss 기능이라 이번 범위 밖이다).
 *
 * 밉 표본: 데스크톱은 textureGrad(uMaterial, uv, dx, dy)로 밉 사슬을 표본한다.
 * SkSL 자식에는 수동 사슬을 쓴다(warp/sksl.ts 실측 규약). roiUV가 p에 대해 선형이라
 * 파생값은 상수다: dFdx(roiUV) = (1/uOutSize.x, 0) / uRegion.zw.
 */

export const MATERIAL_FOOTPRINT_SCALE = 0.55;

/** 정본 skinSurfaceRegion.ts FRAGMENT: region을 size×size로 자른다(쌍선형). */
export const ROI_CROP_SKSL = `
uniform shader uSource;
uniform float4 uRegion;
uniform float2 uOutSize;
uniform float2 uSrcSize;
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  return uSource.eval((uRegion.xy + uv * uRegion.zw) * uSrcSize);
}`;

/**
 * 정본 skinSurface.ts FRAGMENT: 9탭 surface blur. basic은 문턱을 0..1로 나눠 쓰고
 * channel은 102/threshold다.
 */
export const SURFACE_BLUR_SKSL = `
uniform shader uSource;
uniform float2 uStep;
uniform float uLimit;
uniform float uPerChannel;
uniform float2 uOutSize;
uniform float2 uSrcSize;
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  float4 center = float4(uSource.eval(uv * uSrcSize));
  float3 total = float3(center.rgb);
  float3 weights = float3(1.0);
  for (int d = 1; d <= 4; d++) {
    for (int side = 0; side < 2; side++) {
      float2 at = uv + (side == 0 ? -1.0 : 1.0) * float(d) * uStep;
      float3 neighbor = float3(uSource.eval(at * uSrcSize).rgb);
      float3 delta = abs(neighbor - float3(center.rgb));
      float3 weight = uPerChannel == 1.0
        ? max(float3(0.0), float3(1.0) - delta * uLimit)
        : float3(1.0 - smoothstep(0.0, uLimit, length(delta)));
      total += neighbor * weight;
      weights += weight;
    }
  }
  return half4(half3(total / weights), center.a);
}`;

/** 정본 skinSurface.ts GAUSS_FRAGMENT: 가중치 .18/.15/.12/.09/.05의 9탭 가우시안. */
export const SURFACE_GAUSS_SKSL = `
uniform shader uSource;
uniform float2 uStep;
uniform float2 uOutSize;
uniform float2 uSrcSize;
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  float4 total = float4(uSource.eval(uv * uSrcSize)) * 0.18;
  for (int d = 1; d <= 4; d++) {
    float weight = d == 1 ? 0.15 : d == 2 ? 0.12 : d == 3 ? 0.09 : 0.05;
    total += (float4(uSource.eval((uv - float(d) * uStep) * uSrcSize)) + float4(uSource.eval((uv + float(d) * uStep) * uSrcSize))) * weight;
  }
  return half4(total);
}`;

export interface SurfaceCompositeOptions {
  /** 밉 레벨 수. 음수 경로(ROI material)는 1, 양수 경로(pore material)는 사슬 길이다. */
  readonly levels: number;
  /** true면 overlay 혼합, false면 그대로 material 색을 쓴다. 두 판 모두 luma lift다. */
  readonly overlay: boolean;
}

/** 정본 skinSurfaceCompositeShader.ts BODY의 luma 판(overlay 선택 포함). */

function compositeHead(levels: number): string[] {
  const head: string[] = ["uniform shader uSource;", "uniform shader uMask;", "uniform shader uExtraMask;"];
  for (let k = 0; k < levels; k += 1) head.push(`uniform shader uMat${k};`);
  for (let k = 1; k < levels; k += 1) head.push(`uniform float2 uLod${k}Scale;`);
  head.push(
    'uniform float4 uRegion;', 'uniform float uAmount;', 'uniform float uHasExtraMask;',
    'uniform float2 uOutSize;', 'uniform float2 uSrcSize;', 'uniform float2 uMaskSize;',
    'uniform float2 uExtraSize;', 'uniform float2 uMatSize;',
    'const float3 LUMA = float3(0.2126, 0.7152, 0.0722);',
  );
  return head;
}

function compositeSample(levels: number): string {
  return levels > 1
    ? [
      'float4 mipSample(float2 uv, float level) {',
      '  float2 coord = uv * uMatSize;',
      '  half4 c0 = uMat0.eval(coord);',
      ...Array.from({ length: levels - 1 }, (_, k) => `  half4 c${k + 1} = uMat${k + 1}.eval(coord * uLod${k + 1}Scale);`),
      ...Array.from({ length: levels - 1 }, (_, k) => `  if (level < ${k + 1}.0) return mix(c${k}, c${k + 1}, half(level - ${k}.0));`),
      `  return c${levels - 1};`,
      '}',
    ].join('\n')
    : "float4 mipSample(float2 uv) { return float4(uMat0.eval(uv * uMatSize)); }";
}

function compositeLevelOf(levels: number): string {
  return levels > 1
    ? [
      'float levelOf(float2 uv, float2 dx, float2 dy) {',
      '  float sx = distance(dx * uMatSize, vec2(0.0));',
      '  float sy = distance(dy * uMatSize, vec2(0.0));',
      `  return clamp(log2(max(max(sx, sy), 0.001)), 0.0, ${levels - 1}.0);`,
      '}',
    ].join('\n')
    : "";
}

function compositeReference(overlay: boolean): string {
  return overlay
    ? [
      '  float3 low = 2.0 * source.rgb * material.rgb;',
      '  float3 high = 1.0 - 2.0 * (1.0 - source.rgb) * (1.0 - material.rgb);',
      '  float3 reference = mix(low, high, step(float3(0.5), source.rgb));',
    ].join('\n')
    : '  float3 reference = float3(material.rgb);';
}

function compositeMain(levels: number, overlay: boolean, footprint: string): string {
  const reference = compositeReference(overlay);
  return [
    'half4 main(float2 p) {',
    '  float2 imageUV = p / uOutSize;',
    '  float2 roiUV = (imageUV - uRegion.xy) / uRegion.zw;',
    `  float2 materialDx = float2(1.0 / uOutSize.x, 0.0) / uRegion.zw * ${footprint};`,
    `  float2 materialDy = float2(0.0, 1.0 / uOutSize.y) / uRegion.zw * ${footprint};`,
    '  float4 source = float4(uSource.eval(imageUV * uSrcSize));',
    '  float2 regionEnd = uRegion.xy + uRegion.zw;',
    '  // SkSL 호환: 벡터 관계 내장 함수 대신 성분 비교로 쓴다(같은 판정).',
    '  if (imageUV.x < uRegion.x || imageUV.y < uRegion.y || imageUV.x >= regionEnd.x || imageUV.y >= regionEnd.y) return half4(source);',
    '  float extra = uHasExtraMask == 1.0 ? float(uExtraMask.eval(imageUV * uExtraSize).r) : 1.0;',
    levels > 1 ? '  float4 material = mipSample(roiUV, levelOf(roiUV, materialDx, materialDy));' : '  float4 material = mipSample(roiUV);',
    '  float factor = material.a * uAmount * float(uMask.eval(roiUV * uMaskSize).r) * extra;',
    reference,
    '  // 한 번의 lift를 세 채널에 같이 더해 r과 b에서 루마를 뺀 나머지는 그대로 둔다.',
    '  float lift = dot(reference - float3(source.rgb), LUMA) * factor;',
    '  float room = lift < 0.0 ? -min(source.r, min(source.g, source.b)) : 1.0 - max(source.r, max(source.g, source.b));',
    '  lift = lift < 0.0 ? max(lift, room) : min(lift, room);',
    '  float3 rgb = factor > 0.01 ? float3(source.rgb) + float3(lift) : float3(source.rgb);',
    '  return half4(half3(rgb), source.a);',
    '}',
  ].join('\n');
}

export function surfaceCompositeSksl(options: SurfaceCompositeOptions): string {
  const { levels, overlay } = options;
  if (!Number.isInteger(levels) || levels < 1) throw new RangeError("levels must be an integer of 1 or more");
  return [
    ...compositeHead(levels),
    compositeLevelOf(levels),
    compositeSample(levels),
    compositeMain(levels, overlay, MATERIAL_FOOTPRINT_SCALE.toFixed(3)),
  ].filter(Boolean).join('\n');
}
