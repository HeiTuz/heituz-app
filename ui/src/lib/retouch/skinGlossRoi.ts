import type { Landmark } from "./detectTypes";
import { topologyForPoints } from "./face/topology";

export interface SkinGlossPixelPoint {
  readonly x: number;
  readonly y: number;
}

export interface SkinGlossPixelRoi {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function validSize(width: number, height: number): boolean {
  return Number.isInteger(width) && width > 0 && width <= 16777216
    && Number.isInteger(height) && height > 0 && height <= 16777216;
}

export function skinGlossBoundsOfPixels(points: readonly SkinGlossPixelPoint[], width: number, height: number): SkinGlossPixelRoi | null {
  if (!validSize(width, height) || points.length === 0 || points.length > 4096) return null;
  const maxX = Math.fround(width - 1), maxY = Math.fround(height - 1);
  let minX = maxX, minY = maxY, right = 0, bottom = 0;
  for (const point of points) {
    if (!point) return null;
    const x = Math.fround(point.x), y = Math.fround(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  const left = Math.min(maxX, Math.max(0, Math.trunc(Math.fround(minX - 0.5))));
  const top = Math.min(maxY, Math.max(0, Math.trunc(Math.fround(minY - 0.5))));
  const endX = Math.min(maxX, Math.max(0, Math.trunc(Math.fround(right + 0.5))));
  const endY = Math.min(maxY, Math.max(0, Math.trunc(Math.fround(bottom + 0.5))));
  return endX > left && endY > top ? { left, top, width: endX - left, height: endY - top } : null;
}

export function skinGlossMeshRoi(face: readonly Landmark[], width: number, height: number): SkinGlossPixelRoi | null {
  if (face.length !== topologyForPoints(face).pointCount || !validSize(width, height)) return null;
  for (const point of face) if (!point) return null;
  const pixels = face.map(point => ({ x: Math.fround(point.x * width), y: Math.fround(point.y * height) }));
  const roi = skinGlossBoundsOfPixels(pixels, width, height);
  return roi && roi.width > 5 && roi.height > 5 ? roi : null;
}

export function projectSkinGlossPixelRoi(roi: SkinGlossPixelRoi, scale: number, width: number, height: number): SkinGlossPixelRoi | null {
  const ratio = Math.fround(scale);
  if (!validSize(width, height) || !Number.isFinite(ratio) || ratio <= 0
    || ![roi.left, roi.top, roi.width, roi.height].every(value => Number.isInteger(value) && Number.isFinite(Math.fround(value)))
    || roi.left < 0 || roi.top < 0 || roi.width <= 0 || roi.height <= 0) return null;
  const left = Math.trunc(Math.fround(Math.fround(roi.left) * ratio));
  const top = Math.trunc(Math.fround(Math.fround(roi.top) * ratio));
  const endX = Math.trunc(Math.fround(Math.fround(Math.fround(roi.left) + Math.fround(roi.width)) * ratio));
  const endY = Math.trunc(Math.fround(Math.fround(Math.fround(roi.top) + Math.fround(roi.height)) * ratio));
  return left >= 0 && top >= 0 && endX <= width && endY <= height && endX - left >= 2 && endY - top >= 2
    ? { left, top, width: endX - left, height: endY - top } : null;
}
