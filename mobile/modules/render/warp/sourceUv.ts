/**
 * 데스크톱 렌더러의 워프 표본화 수식(ui/src/lib/retouch/shaders.ts의 GLSL sourceUv)을
 * 그대로 옮긴 기준값이다. 맵은 256×512×2 Float32이고 각 칸은 그 칸 중심 출력 좌표가
 * 표본할 원본 정규 좌표(x, y)를 담는 역방향 맵이다. 계산은 f64로 하며, 메시와 SkSL
 * 두 렌더 방식 모두 이 수식을 기대값으로 검증한다(plan 8.2 V2).
 */

export const MAP_WIDTH = 256;
export const MAP_HEIGHT = 512;

/** htr_compose_warp의 출력 맵과 HtrWarpInfo의 화면 쪽 표현. */
export interface WarpMap {
  data: Float32Array;
  width: number;
  height: number;
  heightScale: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), high);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function texel(map: WarpMap, x: number, y: number): [number, number] {
  const i = (y * map.width + x) * 2;
  return [map.data[i], map.data[i + 1]];
}

/**
 * GLSL 원문의 clamp(uv*size - 0.5) 다음 쌍선형, 그리고 uv + disp - (pos + 0.5)/size
 * 순서를 그대로 따른다. uv가 [0,1] 밖이면 가장자리 칸으로 clamp되어 변위가 연장된다.
 */
export function sourceUvAt(
  map: WarpMap,
  u: number,
  v: number
): [number, number] {
  const posX = clamp(u * map.width - 0.5, 0, map.width - 1);
  const posY = clamp(v * map.height - 0.5, 0, map.height - 1);
  const loX = Math.floor(posX);
  const loY = Math.floor(posY);
  const hiX = Math.min(loX + 1, map.width - 1);
  const hiY = Math.min(loY + 1, map.height - 1);
  const fx = posX - loX;
  const fy = posY - loY;
  const near = texel(map, loX, loY);
  const nearRight = texel(map, hiX, loY);
  const nearDown = texel(map, loX, hiY);
  const far = texel(map, hiX, hiY);
  const x = mix(mix(near[0], nearRight[0], fx), mix(nearDown[0], far[0], fx), fy);
  const y = mix(mix(near[1], nearRight[1], fx), mix(nearDown[1], far[1], fx), fy);
  return [
    u + x - (posX + 0.5) / map.width,
    v + y - (posY + 0.5) / map.height,
  ];
}

/** 데스크톱 renderer.ts의 outputHeight와 같은 규칙: round(원본 높이 × heightScale). */
export function expectedOutputHeight(
  sourceHeight: number,
  heightScale: number
): number {
  return Math.round(sourceHeight * heightScale);
}
