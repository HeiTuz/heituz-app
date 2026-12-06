/**
 * sharpness 밴드 격자(plan 8.2 V3). 정본 ui/src/lib/retouch/skinSharpness.ts의
 * 상수와 계산을 그대로 옮긴다. 디테일 밴드는 그림 픽셀 수와 무관한 격자 폭으로
 * 재고, 블러 단계는 그 격자의 SKIN_SHARPNESS_RADIUS 화소다.
 */

export const SKIN_SHARPNESS_RADIUS = 10.0;
export const SKIN_SHARPNESS_GAIN = 1.2;
export const SKIN_SHARPNESS_DETAIL_LIMIT = 0.06;
export const SKIN_SHARPNESS_GRID_WIDTH = 1536;
export const SKIN_SHARPNESS_MAX_AREA = 2000 * 2000;

function bandGrid(width: number, height: number): readonly [number, number] | null {
  if (width <= 10 || height <= 10) return null;
  const ratio = width / height;
  const w = Math.min(SKIN_SHARPNESS_GRID_WIDTH, Math.floor(Math.sqrt(SKIN_SHARPNESS_MAX_AREA * ratio)));
  return [w, Math.round(w / ratio)];
}

/** 디테일을 표본할 격자(격자보다 작은 그림은 격자를 줄인다). 높이는 종횡비를 따른다. */
export function skinSharpnessSize(width: number, height: number): readonly [number, number] | null {
  const grid = bandGrid(width, height);
  if (!grid) return null;
  const scale = Math.min(1, width / grid[0]);
  const w = Math.max(1, Math.round(grid[0] * scale)), h = Math.max(1, Math.round(grid[1] * scale));
  return [w + w % 2, h + h % 2];
}

/** 그림 uv 단위의 블러 단계. 격자 크기(짝수 올림 전) 기준이다. */
export function skinSharpnessStep(width: number, height: number): readonly [number, number] | null {
  const grid = bandGrid(width, height);
  return grid ? [SKIN_SHARPNESS_RADIUS / grid[0], SKIN_SHARPNESS_RADIUS / grid[1]] : null;
}
