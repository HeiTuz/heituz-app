import type { DetectionResult, Landmark } from "./detectTypes";
import type { composeWarp } from "./warpMap";

type Warp = NonNullable<ReturnType<typeof composeWarp>>;

function sample(map: Warp, x: number, y: number): [number, number] {
  const fx = Math.max(0, Math.min(map.width - 1, x * map.width - 0.5));
  const fy = Math.max(0, Math.min(map.height - 1, y * map.height - 0.5));
  const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const at = (dx: number, dy: number, axis: number) => map.data[(Math.min(map.height - 1, iy + dy) * map.width + Math.min(map.width - 1, ix + dx)) * 2 + axis];
  const value = (axis: number) => (at(0, 0, axis) * (1 - tx) + at(1, 0, axis) * tx) * (1 - ty) + (at(0, 1, axis) * (1 - tx) + at(1, 1, axis) * tx) * ty;
  return [value(0), value(1)];
}

export function forwardLandmark(point: Landmark, map: Warp): Landmark {
  let x = point.x, y = point.y;
  const step = 0.001;
  for (let iteration = 0; iteration < 12; iteration += 1) {
    const center = sample(map, x, y), right = sample(map, x + step, y), down = sample(map, x, y + step);
    const ex = center[0] - point.x, ey = center[1] - point.y;
    if (Math.hypot(ex, ey) < 1e-6) break;
    const a = (right[0] - center[0]) / step, b = (down[0] - center[0]) / step;
    const c = (right[1] - center[1]) / step, d = (down[1] - center[1]) / step;
    const determinant = a * d - b * c;
    if (Math.abs(determinant) < 1e-5) break;
    x = Math.max(0, Math.min(1, x - (d * ex - b * ey) / determinant));
    y = Math.max(0, Math.min(1, y - (a * ey - c * ex) / determinant));
  }
  return { ...point, x, y };
}

export function warpedLandmarks(result: DetectionResult, map: Warp | null): DetectionResult {
  if (!map) return result;
  const people = (items: Landmark[][] | null) => items?.map(person => person.map(point => forwardLandmark(point, map))) ?? null;
  return { ...result, faces: people(result.faces), poses: people(result.poses) };
}
