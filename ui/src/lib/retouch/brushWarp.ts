export type BrushMode = "push" | "bloat" | "pinch" | "restore";

export interface BrushPoint {
  x: number;
  y: number;
}

export interface BrushStroke {
  mode: BrushMode;
  radius: number;
  strength: number;
  aspect: number;
  points: BrushPoint[];
}

interface MapData {
  data: Float32Array;
  width: number;
  height: number;
  heightScale: number;
}

function stamp(map: MapData, original: Float32Array | null, stroke: BrushStroke, center: BrushPoint, dx: number, dy: number) {
  const { data, width, height, heightScale } = map;
  const ry = stroke.radius * stroke.aspect / heightScale;
  const x0 = Math.max(0, Math.floor((center.x - stroke.radius) * width));
  const x1 = Math.min(width - 1, Math.ceil((center.x + stroke.radius) * width));
  const y0 = Math.max(0, Math.floor((center.y - ry) * height));
  const y1 = Math.min(height - 1, Math.ceil((center.y + ry) * height));
  for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
    const px = (x + 0.5) / width;
    const py = (y + 0.5) / height;
    const distance = ((px - center.x) / stroke.radius) ** 2 + ((py - center.y) / ry) ** 2;
    if (distance >= 1) continue;
    const weight = (1 - distance) ** 2 * stroke.strength;
    const i = (y * width + x) * 2;
    if (stroke.mode === "restore") {
      if (!original) continue;
      data[i] += (original[i] - data[i]) * weight;
      data[i + 1] += (original[i + 1] - data[i + 1]) * weight;
    } else if (stroke.mode === "push") {
      data[i] -= dx * weight;
      data[i + 1] -= dy * heightScale * weight;
    } else {
      const sign = stroke.mode === "bloat" ? -0.08 : 0.08;
      data[i] += (px - center.x) * sign * weight;
      data[i + 1] += (py - center.y) * heightScale * sign * weight;
    }
    data[i] = Math.max(0, Math.min(1, data[i]));
    data[i + 1] = Math.max(0, Math.min(1, data[i + 1]));
  }
}

/** Apply manual strokes after the automatic maps; restore only removes manual edits. */
export function applyBrushStrokes(map: MapData, strokes: readonly BrushStroke[]): void {
  if (!strokes.length) return;
  const original = strokes.some((stroke) => stroke.mode === "restore") ? map.data.slice() : null;
  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    if (stroke.mode !== "push") stamp(map, original, stroke, stroke.points[0], 0, 0);
    for (let i = 1; i < stroke.points.length; i += 1) {
      const start = stroke.points[i - 1];
      const end = stroke.points[i];
      const distance = Math.hypot(end.x - start.x, (end.y - start.y) / stroke.aspect * map.heightScale);
      const count = Math.max(1, Math.ceil(distance / (stroke.radius * 0.25)));
      for (let step = 1; step <= count; step += 1) {
        const center = { x: start.x + (end.x - start.x) * step / count, y: start.y + (end.y - start.y) * step / count };
        stamp(map, original, stroke, center, (end.x - start.x) / count, (end.y - start.y) / count);
      }
    }
  }
}
