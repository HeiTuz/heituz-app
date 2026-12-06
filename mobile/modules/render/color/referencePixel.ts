/**
 * V1 색감 패스의 화소 단위 CPU 기준(기대값 생산).
 * 색차(ΔE00) 비교는 비교기 소유인 scripts/retouch-golden/ciede2000.mjs가 한다.
 * 하니스는 이 모듈의 referencePixels(기대 RGBA8)와 실제 렌더 RGBA8을 비교기에 넘긴다
 * (정본 6.9절: 평균 0.5 이하, 최대 2 이하 — 최대를 99.9 백분위로 볼지는 승인 대상).
 */

import { preLutPixel, type ColorParams, type Vec3 } from "./colorParams";
import { mixFilterStrength, sampleLutTrilinear } from "./lookLut";
import { applyTableStage, type TablePlanes } from "./tableLut";

/**
 * 룩 없이는 preLutPixel 그대로, 룩이 있으면 삼선형 표본을 강도(0..1)로 섞는다.
 * lut는 RGBA8 계층 배열(toRgba8LayerArray)이다. levels·curves·grade는 V1 범위
 * 밖이므로 포함하지 않는다.
 */
export function referencePixel(
  srgb: Vec3,
  params: ColorParams,
  tables: TablePlanes | null,
  lut: Uint8Array | null,
  lookStrength: number,
): Vec3 {
  const base = preLutPixel(srgb, params);
  const looked =
    lookStrength > 0 && lut
      ? mixFilterStrength(
          base,
          sampleLutTrilinear(lut, base[0], base[1], base[2]),
          lookStrength,
        )
      : base;
  return tables ? applyTableStage(tables, looked) : looked;
}

/** RGBA 전체의 CPU 기준 픽셀. 알파는 그대로 복사한다. */
export function referencePixels(
  rgba: Uint8Array,
  params: ColorParams,
  tables: TablePlanes | null,
  lut: Uint8Array | null,
  lookStrength: number,
): Uint8Array {
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const mapped = referencePixel(
      [rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255],
      params,
      tables,
      lut,
      lookStrength,
    );
    out[i] = Math.round(Math.max(0, Math.min(1, mapped[0])) * 255);
    out[i + 1] = Math.round(Math.max(0, Math.min(1, mapped[1])) * 255);
    out[i + 2] = Math.round(Math.max(0, Math.min(1, mapped[2])) * 255);
    out[i + 3] = rgba[i + 3];
  }
  return out;
}
