/**
 * skin 평면 계산이 쓰는 격자 기하. 정본 ui/src/lib/retouch/skinGeometry.ts의
 * 해당 함수들을 값이 같게 옮긴 것이다. 워프·모공·mouthOpen 등 skin 평면에
 * 쓰이지 않는 함수는 제외했다.
 */

import { skinTextureTopologyForPoints } from "./skinTextureTopology";
import type { TextureMaskPoint } from "./skinTextureMask";

export interface Pt {
  x: number;
  y: number;
}

export interface Plane {
  data: Float32Array;
  width: number;
  height: number;
}

export function newPlane(width: number, height: number): Plane {
  return { data: new Float32Array(width * height), width, height };
}

/** 한 링의 랜드마크를 width x height 격자 픽셀 단위로 바꾼다. */
export function ring(face: readonly TextureMaskPoint[], indices: readonly number[], width: number, height: number): Pt[] {
  return indices.map((i) => ({ x: face[i].x * width, y: face[i].y * height }));
}

/** 다각형을 중심 기준으로 늘리거나 줄인다(1보다 작으면 줄어든다). */
export function grow(points: readonly Pt[], sx: number, sy: number): Pt[] {
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  return points.map((p) => ({ x: cx + (p.x - cx) * sx, y: cy + (p.y - cy) * sy }));
}

/** 짝수-홀수 스캔라인 채우기. 기존 값과 새 값을 최대로 섞는다. */
export function fillPolygon(plane: Plane, points: readonly Pt[], value = 1): void {
  if (points.length < 3) return;
  const { width, height, data } = plane;
  const top = Math.max(0, Math.floor(Math.min(...points.map((p) => p.y))));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(...points.map((p) => p.y))));
  for (let y = top; y <= bottom; y += 1) {
    const cross: number[] = [];
    const sy = y + 0.5;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy)) cross.push(a.x + ((sy - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    cross.sort((p, q) => p - q);
    for (let k = 0; k + 1 < cross.length; k += 2) {
      const from = Math.max(0, Math.ceil(cross[k] - 0.5));
      const to = Math.min(width - 1, Math.floor(cross[k + 1] - 0.5));
      for (let x = from; x <= to; x += 1) data[y * width + x] = Math.max(data[y * width + x], value);
    }
  }
}

export function fillDisc(plane: Plane, center: Pt, radius: number, value = 1): void {
  const { width, height, data } = plane;
  const y0 = Math.max(0, Math.floor(center.y - radius));
  const y1 = Math.min(height - 1, Math.ceil(center.y + radius));
  const x0 = Math.max(0, Math.floor(center.x - radius));
  const x1 = Math.min(width - 1, Math.ceil(center.x + radius));
  for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
    if ((x + 0.5 - center.x) ** 2 + (y + 0.5 - center.y) ** 2 <= radius * radius) data[y * width + x] = Math.max(data[y * width + x], value);
  }
}

/** 가로·세로 박스 블러를 세 번 반복한다(가우시안 근사). 반지름은 픽셀 단위다. */
export function blurPlane(plane: Plane, radius: number): void {
  const r = Math.round(radius);
  if (r < 1) return;
  const { width, height, data } = plane;
  const tmp = new Float32Array(data.length);
  const pass = (src: Float32Array, dst: Float32Array, length: number, lines: number, stride: number, step: number) => {
    const norm = 1 / (2 * r + 1);
    for (let line = 0; line < lines; line += 1) {
      const offset = line * stride;
      let sum = 0;
      for (let i = -r; i <= r; i += 1) sum += src[offset + Math.min(length - 1, Math.max(0, i)) * step];
      for (let i = 0; i < length; i += 1) {
        dst[offset + i * step] = sum * norm;
        sum += src[offset + Math.min(length - 1, i + r + 1) * step] - src[offset + Math.max(0, i - r) * step];
      }
    }
  };
  for (let n = 0; n < 3; n += 1) {
    pass(data, tmp, width, height, width, 1);
    pass(tmp, data, height, width, 1, width);
  }
}

/** 볼 랜드마크 사이 거리(원본 좌표). 이미지 폭에 대한 비율이다. */
export function faceWidth(face: readonly TextureMaskPoint[]): number {
  const ends = skinTextureTopologyForPoints(face).widthEnds;
  const [right, left] = [face[ends[0]], face[ends[1]]];
  return Math.hypot(left.x - right.x, left.y - right.y);
}
