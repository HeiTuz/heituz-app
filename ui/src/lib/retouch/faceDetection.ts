import type { Landmark, Size } from "./detectTypes";
import { topologyForPoints } from "./face/topology";

export interface FaceCrop { left: number; top: number; width: number; height: number }
type ScanCrop = (crop: FaceCrop) => Landmark[][];

export function hasFaceDetail(data: Uint8ClampedArray): boolean {
  const low = [255, 255, 255], high = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 16) continue;
    for (let channel = 0; channel < 3; channel += 1) {
      low[channel] = Math.min(low[channel], data[i + channel]); high[channel] = Math.max(high[channel], data[i + channel]);
      if (high[channel] - low[channel] > 2) return true;
    }
  }
  return false;
}

function bounds(face: readonly Landmark[]): FaceCrop | null {
  const mesh = topologyForPoints(face).meshPointCount;
  if (face.length < mesh || face.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const x = face.slice(0, mesh).map(p => p.x), y = face.slice(0, mesh).map(p => p.y);
  const left = Math.min(...x), top = Math.min(...y);
  const width = Math.max(...x) - left, height = Math.max(...y) - top;
  return width > 0.01 && height > 0.01 ? { left, top, width, height } : null;
}

function overlap(a: FaceCrop, b: FaceCrop): number {
  const area = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left))
    * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  return area / (a.width * a.height + b.width * b.height - area);
}

export function mapCropFace(face: readonly Landmark[], crop: FaceCrop): Landmark[] {
  return face.map(p => ({ ...p, x: crop.left + p.x * crop.width, y: crop.top + p.y * crop.height, z: p.z * crop.width }));
}

function padded(box: FaceCrop): FaceCrop {
  const left = Math.max(0, box.left - box.width * 0.4), top = Math.max(0, box.top - box.height * 0.4);
  return { left, top, width: Math.min(1, box.left + box.width * 1.4) - left, height: Math.min(1, box.top + box.height * 1.4) - top };
}

function scanMapped(scan: ScanCrop, crop: FaceCrop): Landmark[][] {
  return scan(crop).map(face => mapCropFace(face, crop)).filter(face => bounds(face) !== null);
}

export function refineFaceDetections(initial: Landmark[][], size: Size, scan: ScanCrop): Landmark[][] {
  if (initial.length) return initial.map(face => {
    const box = bounds(face);
    if (!box || Math.min(box.width * size.width, box.height * size.height) >= 256) return face;
    const candidates = scanMapped(scan, padded(box));
    return candidates.find(candidate => { const found = bounds(candidate); return found !== null && overlap(box, found) > 0.5; }) ?? face;
  });
  const found: Landmark[][] = [];
  const regions: FaceCrop[] = [{ left: 0.2, top: 0.2, width: 0.6, height: 0.6 }];
  for (const top of [0, 0.45]) for (const left of [0, 0.45]) regions.push({ left, top, width: 0.55, height: 0.55 });
  for (const crop of regions) {
    for (const face of scanMapped(scan, crop)) {
      const box = bounds(face);
      if (box && !found.some(prior => { const other = bounds(prior); return other !== null && overlap(box, other) > 0.4; })) found.push(face);
      if (found.length === 4) return found;
    }
  }
  return found;
}
