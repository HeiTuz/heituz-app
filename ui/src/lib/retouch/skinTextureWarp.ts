import type { WarpField } from "./semanticMask";
import type { SurfaceRegion } from "./skinSurfaceRegion";

export function skinTextureWarpedRegion(region: SurfaceRegion, field: WarpField | null): SurfaceRegion {
  if (!field) return region;
  let left = 1, top = 1, right = 0, bottom = 0, count = 0;
  const sourceRight = region.left + region.width, sourceBottom = region.top + region.height;
  for (let y = 0; y < field.height; y++) for (let x = 0; x < field.width; x++) {
    const index = (y * field.width + x) * 2, u = field.data[index], v = field.data[index + 1];
    if (u < region.left || u > sourceRight || v < region.top || v > sourceBottom) continue;
    left = Math.min(left, (x - 0.5) / field.width);
    top = Math.min(top, (y - 0.5) / field.height);
    right = Math.max(right, (x + 1.5) / field.width);
    bottom = Math.max(bottom, (y + 1.5) / field.height);
    count++;
  }
  if (!count) return region;
  if (Math.abs(left - region.left) <= 2 / field.width && Math.abs(right - sourceRight) <= 2 / field.width
    && Math.abs(top - region.top) <= 2 / field.height && Math.abs(bottom - sourceBottom) <= 2 / field.height) return region;
  left = Math.max(0, left); top = Math.max(0, top);
  right = Math.min(1, right); bottom = Math.min(1, bottom);
  return { left, top, width: right - left, height: bottom - top };
}
