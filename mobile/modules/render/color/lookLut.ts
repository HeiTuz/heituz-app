/**
 * 룩 LUT(.cube 64³) 로더와 CPU 참조 표본기(ui/src/lib/retouch/filterLut.ts 포트).
 * Iridas .cube를 파싱해 RGBA8 계층으로 묶고(layer = B, row = G, col = R),
 * 삼선형으로 표본한 뒤 강도로 섞는다. GPU 경로는 같은 표를 2D 이미지
 * (width = size, height = size × size)로 올려 SkSL에서 같은 좌표 수학으로 읽는다.
 */

import type { Vec3 } from "./colorParams";

export const LUT_SIZE = 64;
const LUT_ENTRIES = LUT_SIZE * LUT_SIZE * LUT_SIZE;

export type ParsedCube = { size: number; values: Float32Array };
export type Rgb = Vec3;

export function parseCube(text: string): ParsedCube {
  let size = 0;
  const values = new Float32Array(LUT_ENTRIES * 3);
  let index = 0;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.split("#", 1)[0].trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (line.startsWith("LUT_3D_SIZE")) {
      size = Number(line.split(/\s+/)[1]);
      continue;
    }
    if (line.startsWith("TITLE ")) continue;
    if (line.startsWith("DOMAIN_")) {
      const [tag, ...domain] = line.split(/\s+/);
      const expected = tag === "DOMAIN_MIN" ? 0 : tag === "DOMAIN_MAX" ? 1 : null;
      if (expected === null || domain.length !== 3 || domain.some((v) => Number(v) !== expected)) {
        throw new Error("unsupported cube domain");
      }
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length !== 3) throw new Error("invalid cube row");
    if (index + 3 > values.length) throw new Error("too many entries");
    for (let k = 0; k < 3; k += 1) {
      const v = Number(parts[k]);
      if (!Number.isFinite(v)) throw new Error('invalid cube value "' + parts[k] + '"');
      values[index + k] = v;
    }
    index += 3;
  }
  if (size !== LUT_SIZE) throw new Error('unexpected size ' + size);
  if (index !== values.length) throw new Error('entry count ' + index / 3);
  return { size, values };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** RGBA8 계층 배열. layer = B, row = G, col = R — Skia 2D 이미지의 행우선 레이아웃과 같다. */
export function toRgba8LayerArray({ size, values }: ParsedCube): Uint8Array {
  const count = size * size * size;
  const out = new Uint8Array(count * 4);
  for (let i = 0; i < count; i += 1) {
    out[i * 4] = Math.round(clamp01(values[i * 3]) * 255);
    out[i * 4 + 1] = Math.round(clamp01(values[i * 3 + 1]) * 255);
    out[i * 4 + 2] = Math.round(clamp01(values[i * 3 + 2]) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}

export function layerIndexFor(size: number, r: number, g: number, b: number): number {
  return ((b * size + g) * size + r) * 4;
}

/** RGBA8 표를 Skia 2D 이미지로 올릴 때의 크기와 행 길이. */
export function lutImageDims(
  size = LUT_SIZE,
): { width: number; height: number; bytesPerRow: number } {
  return { width: size, height: size * size, bytesPerRow: size * 4 };
}

/** filterLut.ts의 layerIndexFor와 같은 좌표를 2D 이미지 화소 (x, y)로 바꾼다. */
export function lutTexel(size: number, r: number, g: number, b: number): { x: number; y: number } {
  return { x: r, y: b * size + g };
}

export function sampleLutTrilinear(
  rgba: Uint8Array,
  r: number,
  g: number,
  b: number,
  size = LUT_SIZE,
): Rgb {
  const max = size - 1;
  const pos = [clamp01(r) * max, clamp01(g) * max, clamp01(b) * max];
  const lo = pos.map((p) => Math.min(Math.floor(p), max - 1));
  const f = pos.map((p, i) => p - lo[i]);
  const out: Rgb = [0, 0, 0];
  for (let db = 0; db < 2; db += 1) {
    const wb = db ? f[2] : 1 - f[2];
    for (let dg = 0; dg < 2; dg += 1) {
      const wg = dg ? f[1] : 1 - f[1];
      for (let dr = 0; dr < 2; dr += 1) {
        const w = wb * wg * (dr ? f[0] : 1 - f[0]);
        if (w === 0) continue;
        const off = layerIndexFor(size, lo[0] + dr, lo[1] + dg, lo[2] + db);
        out[0] += w * rgba[off];
        out[1] += w * rgba[off + 1];
        out[2] += w * rgba[off + 2];
      }
    }
  }
  return [out[0] / 255, out[1] / 255, out[2] / 255];
}

/** 강도는 0..1이다(engine filterLut의 0..100과 다르다). */
export function mixFilterStrength(base: Rgb, filtered: Rgb, strength: number): Rgb {
  return [
    base[0] + (filtered[0] - base[0]) * strength,
    base[1] + (filtered[1] - base[1]) * strength,
    base[2] + (filtered[2] - base[2]) * strength,
  ];
}

export function applyFilterLut(rgba: Uint8Array, color: Rgb, strength: number): Rgb {
  if (!(strength > 0)) return [color[0], color[1], color[2]];
  return mixFilterStrength(
    color,
    sampleLutTrilinear(rgba, color[0], color[1], color[2]),
    strength,
  );
}
