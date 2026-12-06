/**
 * 자동 색감 입력 축소와 combo 소형 렌더 재현(제품 호출 가능, 하니스 밖).
 * - 자동 입력(ED-2): 실제 Chrome 캔버스 합성의 재현. 2의 거듭제곱 비율(log2 정수)은
 *   2×2 합을 먼저 더해 4로 정수나눈 레벨 체인의 순수 레벨이고, 그 외 비율은 두 레벨
 *   bilinear RGB를 L = log2(비율) - 0.5의 소수 가중치로 섞은 뒤 +0.5 내림이다.
 *   출력 크기는 웹 renderDriver.mjs autoValues와 같다(원본이 작으면 확대한다).
 * - combo 소형 렌더(웹 renderDriver.mjs comboLevels): 웹은 WebGL로 원본 텍스처를
 *   그대로 쓰고(LINEAR_MIPMAP_LINEAR + generateMipmap) 소형 뷰포트에서 색 연산 뒤
 *   readback한다. 축소가 필요하면 CPU 순수로 같은 경로를 재현한다: renderer.smallSize
 *   규칙(장변 1024 상한, 확대 없음), 표본 위치 (x+0.5)×축소비, trilinear
 *   (LOD = log2(축소비), 바이어스 없음), mip 체인은 2×2 평균 반올림(실측 확정 —
 *   내림은 B3 하한이 1 어긋난다). 원본 크기일 때는 색 연산과 readback이 제품 렌더러와
 *   같아야 하므로 CPU 재현 대신 제품 GPU 렌더를 쓴다(grayworldSmallRgba가 null).
 */

import { preLutPixel, type ColorParams } from "./colorParams";

/** ED-2: 자동 색감 계산 입력의 장변이다. */
export const AUTO_LONG_SIDE = 512;
/** combo 소형 렌더의 장변 상한(engine renderer.smallSize)이다. */
export const COMBO_SMALL_LONG_SIDE = 1024;

/** 자동 입력 크기(renderDriver autoValues 규칙: s = 장변/최대변, 원본이 작으면 확대). */
export function autoInputSize(width: number, height: number): { width: number; height: number } {
  const scale = AUTO_LONG_SIDE / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** combo 소형 렌더 크기(engine renderer.smallSize 규칙: 장변 1024 상한, 확대 없음). */
export function comboSmallRenderSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, COMBO_SMALL_LONG_SIDE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 2×2 합을 먼저 더하고 4로 정수나눈 한 단계(내림 — 자동 축소 레벨 체인). */
function halveLevelFloor(src: Uint8Array, w: number, h: number): { rgba: Uint8Array; w: number; h: number } {
  const nw = Math.max(1, Math.floor(w / 2));
  const nh = Math.max(1, Math.floor(h / 2));
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y += 1) {
    for (let x = 0; x < nw; x += 1) {
      const o = (y * nw + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const sum =
          src[(2 * y * w + 2 * x) * 4 + c] +
          src[(2 * y * w + 2 * x + 1) * 4 + c] +
          src[((2 * y + 1) * w + 2 * x) * 4 + c] +
          src[((2 * y + 1) * w + 2 * x + 1) * 4 + c];
        out[o + c] = Math.floor(sum / 4);
      }
    }
  }
  return { rgba: out, w: nw, h: nh };
}

/** mip 체인 한 단계: 2×2 평균의 반올림(gl.generateMipmap 실측 확정 — 내림은 하한이 1 어긋난다). */
function halveMipRound(src: Uint8Array, w: number, h: number): { rgba: Uint8Array; w: number; h: number } {
  const nw = Math.max(1, Math.floor(w / 2));
  const nh = Math.max(1, Math.floor(h / 2));
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y += 1) {
    for (let x = 0; x < nw; x += 1) {
      const o = (y * nw + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const sum =
          src[(2 * y * w + 2 * x) * 4 + c] +
          src[(2 * y * w + 2 * x + 1) * 4 + c] +
          src[((2 * y + 1) * w + 2 * x) * 4 + c] +
          src[((2 * y + 1) * w + 2 * x + 1) * 4 + c];
        out[o + c] = Math.floor(sum / 4 + 0.5);
      }
    }
  }
  return { rgba: out, w: nw, h: nh };
}

/** 화소 중심 좌표의 bilinear 표본(한 레벨, RGB). */
function bilinearAt(
  src: Uint8Array,
  w: number,
  h: number,
  px: number,
  py: number,
): [number, number, number] {
  let x0 = Math.floor(px);
  let y0 = Math.floor(py);
  const fx = px - x0;
  const fy = py - y0;
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  x0 = Math.max(0, Math.min(x0, w - 1));
  y0 = Math.max(0, Math.min(y0, h - 1));
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    const p00 = src[(y0 * w + x0) * 4 + c];
    const p10 = src[(y0 * w + x1) * 4 + c];
    const p01 = src[(y1 * w + x0) * 4 + c];
    const p11 = src[(y1 * w + x1) * 4 + c];
    out[c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
  }
  return out;
}

/** 화소 중심 좌표의 bilinear 표본(축소·확대 겸용, 부동소수 채널). */
function bilinearResample(
  src: Uint8Array,
  w: number,
  h: number,
  tw: number,
  th: number,
): Float64Array {
  const out = new Float64Array(tw * th * 4);
  for (let y = 0; y < th; y += 1) {
    const sy = ((y + 0.5) * h) / th - 0.5;
    let y0 = Math.floor(sy);
    const fy = sy - y0;
    const y1 = Math.min(y0 + 1, h - 1);
    y0 = Math.max(0, Math.min(y0, h - 1));
    for (let x = 0; x < tw; x += 1) {
      const sx = ((x + 0.5) * w) / tw - 0.5;
      let x0 = Math.floor(sx);
      const fx = sx - x0;
      const x1 = Math.min(x0 + 1, w - 1);
      x0 = Math.max(0, Math.min(x0, w - 1));
      const o = (y * tw + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const p00 = src[(y0 * w + x0) * 4 + c];
        const p10 = src[(y0 * w + x1) * 4 + c];
        const p01 = src[(y1 * w + x0) * 4 + c];
        const p11 = src[(y1 * w + x1) * 4 + c];
        out[o + c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
      }
    }
  }
  return out;
}

function floorBytes(values: Float64Array): Uint8Array {
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = Math.floor(values[i] + 0.5);
  return out;
}

function levelOf(orig: Uint8Array, w: number, h: number, level: number): { rgba: Uint8Array; w: number; h: number } {
  let s = { rgba: orig, w, h };
  for (let k = 0; k < level; k += 1) s = halveLevelFloor(s.rgba, s.w, s.h);
  return s;
}

/**
 * 자동 입력(ED-2)의 실제 Chrome 캔버스 축소 재현. 2의 거듭제곱 비율은 그 레벨의
 * 순수 값이고, 그 외는 두 레벨 bilinear를 소수 가중치로 섞은 뒤 +0.5 내림이다.
 */
export function webDownscaleRgba(
  orig: Uint8Array,
  w: number,
  h: number,
  tw: number,
  th: number,
): { rgba: Uint8Array; width: number; height: number } {
  const ratio = Math.max(w / tw, h / th);
  const logRatio = Math.log2(ratio);
  if (Math.abs(logRatio - Math.round(logRatio)) < 1e-9) {
    const level = levelOf(orig, w, h, Math.max(0, Math.round(logRatio)));
    return { rgba: floorBytes(bilinearResample(level.rgba, level.w, level.h, tw, th)), width: tw, height: th };
  }
  const weighted = Math.max(0, logRatio - 0.5);
  const levelA = Math.floor(weighted);
  const frac = weighted - levelA;
  const lvA = levelOf(orig, w, h, levelA);
  const a = bilinearResample(lvA.rgba, lvA.w, lvA.h, tw, th);
  if (frac === 0) return { rgba: floorBytes(a), width: tw, height: th };
  const lvB = levelOf(orig, w, h, levelA + 1);
  const b = bilinearResample(lvB.rgba, lvB.w, lvB.h, tw, th);
  const blended = new Float64Array(a.length);
  for (let i = 0; i < a.length; i += 1) blended[i] = a[i] * (1 - frac) + b[i] * frac;
  return { rgba: floorBytes(blended), width: tw, height: th };
}

/**
 * combo 소형 렌더의 CPU 재현(축소가 필요할 때만): mip 체인 + trilinear
 * (LOD = log2(축소비), 바이어스 없음)로 원본을 표본하고 같은 화소에서 색 연산을
 * 한 뒤 반올림 readback한다. 원본 크기(smallSize == 원본)일 때는 null을 돌려
 * 제품 GPU 렌더(renderColorPass)를 쓰게 한다 — 그때는 색 연산과 readback이 제품
 * 렌더러와 같아야 re측정도 일치한다.
 */
export function grayworldSmallRgba(
  full: { rgba: Uint8Array; width: number; height: number },
  color: ColorParams,
  tw: number,
  th: number,
): Uint8Array | null {
  if (tw === full.width && th === full.height) return null;
  const lambda = Math.max(0, Math.log2(Math.max(full.width, full.height) / Math.max(tw, th)));
  const loLevel = Math.floor(lambda);
  const frac = lambda - loLevel;
  const mips: Array<{ rgba: Uint8Array; w: number; h: number }> = [{ rgba: full.rgba, w: full.width, h: full.height }];
  for (let k = 0; k <= loLevel; k += 1) {
    const prev = mips[mips.length - 1];
    mips.push(halveMipRound(prev.rgba, prev.w, prev.h));
  }
  const out = new Uint8Array(tw * th * 4);
  for (let y = 0; y < th; y += 1) {
    for (let x = 0; x < tw; x += 1) {
      const px = ((x + 0.5) * full.width) / tw;
      const py = ((y + 0.5) * full.height) / th;
      const s0 = bilinearAt(mips[loLevel].rgba, mips[loLevel].w, mips[loLevel].h, px / 2 ** loLevel, py / 2 ** loLevel);
      const s1 = bilinearAt(mips[loLevel + 1].rgba, mips[loLevel + 1].w, mips[loLevel + 1].h, px / 2 ** (loLevel + 1), py / 2 ** (loLevel + 1));
      const srgb: [number, number, number] = [
        (s0[0] * (1 - frac) + s1[0] * frac) / 255,
        (s0[1] * (1 - frac) + s1[1] * frac) / 255,
        (s0[2] * (1 - frac) + s1[2] * frac) / 255,
      ];
      const mapped = preLutPixel(srgb, color);
      const o = (y * tw + x) * 4;
      out[o] = Math.round(mapped[0] * 255);
      out[o + 1] = Math.round(mapped[1] * 255);
      out[o + 2] = Math.round(mapped[2] * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}
