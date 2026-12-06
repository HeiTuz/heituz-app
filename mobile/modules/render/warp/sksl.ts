/**
 * 제품 기본 SkSL: f32 비트 수송 3평면 + 수동 밉 트라이리니어(실측 5/5, 최대 1.916).
 * 맵 평면(mapEncode.ts)과 소스 밉 레벨(sourceMips.ts)은 Nearest/Linear 이미지
 * 셰이더로 들어오고, 자식 좌표 공간은 이미지 화소 좌표라 텍셀 i는 eval(i + 0.5)로
 * 읽는다. children 순서는 선언 순서(소스 레벨, 맵 평면)다.
 *
 * 실측 노트 1(2026-11-27): eval은 정규화된 [0,1]을 돌려준다. 바이트 코드로 착각해
 * hi*256을 만들면 맵이 약 -0.496 상수가 돼 출력이 소스 (0,0) 한 색으로 무너진다.
 * 그래서 ×255로 바이트 코드를 복원한 뒤 조립한다.
 * 실측 노트 2: 지수는 차이 e-127만으로 잰다. 2^127으로 나누면 역수 2^-127이
 * 비정규 플러시로 0이 돼 복원이 상수가 됐다. e=0 분기의 2^-126은 최소 정규값이라
 * 리터럴이 안전하다.
 */

const MAP_FETCH_F32 = `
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
  // e=0 분기의 2^-126은 최소 정규값이라 리터럴이 안전하다.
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
}`;

const SOURCE_UV = `
vec2 sourceUv(vec2 uv) {
  vec2 pos = clamp(uv * uMapSize - 0.5, vec2(0.0), uMapSize - 1.0);
  vec2 lo = floor(pos);
  vec2 hi = min(lo + 1.0, uMapSize - 1.0);
  float2 fx = fract(pos);
  vec2 a = mix(mapFetch(lo), mapFetch(vec2(hi.x, lo.y)), fx.x);
  vec2 b = mix(mapFetch(vec2(lo.x, hi.y)), mapFetch(hi), fx.x);
  return uv + mix(a, b, fx.y) - (pos + 0.5) / uMapSize;
}`;

const MAIN_PLAIN = `
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  return uSrc0.eval(sourceUv(uv) * uSrcSize);
}`;

/** 레벨 수에 맞춰 표본·블렌드 사슬을 만든다. 레벨 좌표는 실제 레벨 크기 비율을 쓴다. */
function mainMip(levels: number): string {
  const samples = Array.from({ length: levels }, (_, k) => {
    const coord = k === 0 ? "coord" : `coord * uLod${k}Scale`;
    return `  half4 c${k} = uSrc${k}.eval(${coord});`;
  });
  const chain: string[] = [];
  for (let k = 0; k + 1 < levels; k += 1) {
    chain.push(`  if (level < ${k + 1}.0) return mix(c${k}, c${k + 1}, half(level - ${k}.0));`);
  }
  return `
half4 main(float2 p) {
  float2 uv = p / uOutSize;
  float2 suv = sourceUv(uv);
  // 국소 축적: GPU 쿼드 쌍의 파생 함수와 같은 관행(짝수 화소 +1, 홀수 화소 -1 이웃).
  // (웹 화면 y는 아래가 기준이지만 거리만 쓰므로 부호는 결과에 없다.)
  int px = int(floor(p.x));
  int py = int(floor(p.y));
  float2 ex = vec2(1.0 / uOutSize.x, 0.0);
  float2 ey = vec2(0.0, 1.0 / uOutSize.y);
  float2 dx = (mod(float(px), 2.0) == 0.0 ? sourceUv(uv + ex) : sourceUv(uv - ex)) - suv;
  float2 dy = (mod(float(py), 2.0) == 0.0 ? sourceUv(uv + ey) : sourceUv(uv - ey)) - suv;
  float sx = distance(dx * uSrcSize, vec2(0.0));
  float sy = distance(dy * uSrcSize, vec2(0.0));
  float level = clamp(log2(max(max(sx, sy), 0.001)), 0.0, ${levels - 1}.0);
  float2 coord = suv * uSrcSize;
${samples.join("\n")}
${chain.join("\n")}
  return c${levels - 1};
}`;
}

/** 맵 평면 방식과 밉 레벨 수에 맞춰 SkSL 소스를 조립한다. float 유니폼의 선언
 * 순서(uOutSize, uSrcSize, uMapSize, uLod*k*Scale)가 warpUniforms 배열 순서와
 * 같아야 한다 — 어긋나면 유니폼이 밀려 출력이 단색이 된다(실측 사고 1회). */
export function buildWarpSksl(levels: number): string {
  const src = Array.from({ length: levels }, (_, k) => `uniform shader uSrc${k};`).join("\n");
  const lod = Array.from({ length: Math.max(0, levels - 1) }, (_, k) => `uniform float2 uLod${k + 1}Scale;`).join("\n");
  const maps = "uniform shader uMap0;\nuniform shader uMap1;\nuniform shader uMap2;";
  const main = levels > 1 ? mainMip(levels) : MAIN_PLAIN;
  return [
    src,
    maps,
    "uniform float2 uOutSize;",
    "uniform float2 uSrcSize;",
    "uniform float2 uMapSize;",
    lod,
    MAP_FETCH_F32,
    SOURCE_UV,
    main,
  ].join("\n");
}

export interface Size {
  width: number;
  height: number;
}

/** 유니폼 평면 배열: uOutSize, uSrcSize, uMapSize 각 2개, 밉이면 레벨별 비율이 뒤에 붙는다. */
export function warpUniforms(
  outputSize: Size,
  sourceSize: Size,
  mapSize: Size,
  lodScales?: Size[]
): number[] {
  const base = [
    outputSize.width,
    outputSize.height,
    sourceSize.width,
    sourceSize.height,
    mapSize.width,
    mapSize.height,
  ];
  if (!lodScales) return base;
  const scales = lodScales.flatMap((scale) => [scale.width, scale.height]);
  return [...base, ...scales];
}
