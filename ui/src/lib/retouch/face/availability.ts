import type { DetectionResult } from "../detectTypes";
import { normalizeFace } from "../faceKeys";
import { composeHandles } from "./handle";
import { buildFaceHandles } from "./registry";
import { buildWeights } from "./weights";

export function neckAvailable(key: "neckLeft" | "neckRight", selected: number, detection: DetectionResult | null): boolean {
  const points = detection?.faces?.[selected], mask = detection?.segmentation;
  if (!detection || !points || !mask) return false;
  const handles = buildFaceHandles(normalizeFace({ selected, values: { [key]: 100 } }), points, detection);
  if (!handles.length) return false;
  const bounds = [Math.min(...handles.map((h) => h.x - h.rx)), Math.max(...handles.map((h) => h.x + h.rx)),
    Math.min(...handles.map((h) => h.y - h.ry)), Math.max(...handles.map((h) => h.y + h.ry))];
  const { grid, handles: safe } = buildWeights(mask, handles, bounds);
  for (let j = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++) {
    if (grid.w[j * grid.nx + i] < 0.02) continue;
    const x = grid.left + (i + 0.5) * grid.cw, y = grid.top + (j + 0.5) * grid.ch;
    const [sx, sy] = composeHandles(x, y, safe);
    const movement = Math.hypot((sx - x) * detection.original.width, (sy - y) * detection.original.height) * grid.w[j * grid.nx + i];
    if (movement > 0.5) return true;
  }
  return false;
}
