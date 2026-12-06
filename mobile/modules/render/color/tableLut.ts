/**
 * levels 표 단계의 베이크와 CPU 표본(ui/src/lib/retouch/lutBake.ts 포트, V1 범위).
 * V1 레시피는 curves를 항등으로 두고 levels.rgb만 패치하므로 표 한 행의 r=g=b는
 * applyLevels(levels.rgb, x)이고 luma 곡선은 항등이다. Skia 자식 표본은 half(f16)로
 * 돌아오므로 표 값을 16비트 고정소수로 양자화해 두 장의 불투명 RGBA_8888 평면에
 * 싼다(warp 모듈 mapEncode.ts와 같은 방식). 재구성은 (hi × 256 + lo) / 65535다.
 */

import type { LevelsParams } from "./autoColor";

/** 데스크톱 lutBake.ts LUT_SIZE와 같은 입력 칸 수다. */
export const TABLE_LUT_SIZE = 4096;

export interface TablePlanes {
  /** 상위 바이트 평면: r=표 값의 hi 바이트, g·b는 0(셰이더가 r만 읽는다), a=255. */
  hi: Uint8Array;
  /** 하위 바이트 평면: r=표 값의 lo 바이트, g·b는 0, a=255. */
  lo: Uint8Array;
  size: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Input black/white points, midtone gamma, then the output range, in encoded values (lutBake.ts 포트). */
export function applyLevels(levels: LevelsParams, x: number): number {
  const span = Math.max(levels.inWhite - levels.inBlack, 1e-6);
  const t = clamp01((x - levels.inBlack) / span) ** (1 / levels.gamma);
  return levels.outBlack + t * (levels.outWhite - levels.outBlack);
}

/**
 * levels.rgb 표 한 행을 16비트 두 평면으로 베이크한다. levelsRgb가 null이면 항등
 * 표(출력 = 입력)다. 크기는 TABLE_LUT_SIZE다.
 */
export function bakeLevelsTablePlanes(levelsRgb: LevelsParams | null): TablePlanes {
  const size = TABLE_LUT_SIZE;
  const hi = new Uint8Array(size * 4);
  const lo = new Uint8Array(size * 4);
  for (let i = 0; i < size; i += 1) {
    const x = i / (size - 1);
    const value = levelsRgb ? applyLevels(levelsRgb, x) : x;
    let v16 = Math.round(clamp01(value) * 65535);
    if (v16 < 0) v16 = 0;
    if (v16 > 65535) v16 = 65535;
    hi[i * 4] = (v16 >>> 8) & 0xff;
    lo[i * 4] = v16 & 0xff;
    hi[i * 4 + 3] = 255;
    lo[i * 4 + 3] = 255;
  }
  return { hi, lo, size };
}

/** 평면에서 화소 i의 표 값을 되살린다(r=g=b 채널). */
export function tablePlaneValue(table: TablePlanes, i: number): number {
  const o = i * 4;
  return (table.hi[o] * 256 + table.lo[o]) / 65535;
}

/**
 * SkSL lutAt과 같은 이웃 보간(CPU 기준). 셰이더 tap은 f16으로 돌아오므로 실제 렌더와는
 * 표 값 하나당 상대 오차 2^-11(약 4.9e-4)까지 어긋날 수 있다(기준 판정은 비교기 ΔE00이
 * 흡수한다).
 */
export function sampleLevelsTable(table: TablePlanes, x: number): number {
  const f = clamp01(x) * (table.size - 1);
  const i0 = Math.floor(f);
  const i1 = Math.min(i0 + 1, table.size - 1);
  const v0 = tablePlaneValue(table, i0);
  const v1 = tablePlaneValue(table, i1);
  return v0 + (v1 - v0) * (f - i0);
}

/** 표 단계를 지난 RGB(CPU 기준). 채널마다 같은 표를 읽는다(luma 곡선은 V1에서 항등). */
export function applyTableStage(
  table: TablePlanes,
  c: [number, number, number],
): [number, number, number] {
  return [sampleLevelsTable(table, c[0]), sampleLevelsTable(table, c[1]), sampleLevelsTable(table, c[2])];
}
