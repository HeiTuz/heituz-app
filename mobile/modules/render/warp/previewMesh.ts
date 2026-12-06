import type { WarpMap } from "./sourceUv";
import type { WarpMeshBand, WarpMeshInput } from "./mesh";

export const PREVIEW_MESH_MAX_WIDTH = 36;
export const PREVIEW_MESH_MAX_HEIGHT = 72;

type Axis = { center: number; vertex: number; lo: number; hi: number; fraction: number; origin: number };
type Grid = { positions: WarpMeshBand["positions"]; indices: number[]; xs: Axis[]; ys: Axis[] };
let cached: { key: string; grid: Grid } | undefined;
let texturePool: { count: number; points: WarpMeshBand["textures"] } | undefined;

function pooledTextures(count: number): WarpMeshBand["textures"] {
  if (texturePool?.count === count) return texturePool.points;
  const points = Array.from({ length: count }, () => ({ x: 0, y: 0 }));
  texturePool = { count, points };
  return points;
}

function axis(size: number, sourceSize: number): Axis[] {
  const result: Axis[] = [];
  for (let i = 0; i < size + 2; i += 1) {
    const center = (Math.min(Math.max(i - 1, 0), size - 1) + 0.5) / size;
    const vertex = i === size + 1 ? 1 : (i - 0.5) / size;
    const p = Math.min(Math.max(center * sourceSize - 0.5, 0), sourceSize - 1);
    const lo = Math.floor(p);
    result.push({ center, vertex, lo, hi: Math.min(lo + 1, sourceSize - 1), fraction: p - lo, origin: (p + 0.5) / sourceSize });
  }
  return result;
}

function grid(width: number, height: number, mapWidth: number, mapHeight: number, outputWidth: number, outputHeight: number): Grid {
  const key = `${width},${height},${mapWidth},${mapHeight},${outputWidth},${outputHeight}`;
  if (cached?.key === key) return cached.grid;
  const positions: Grid["positions"] = [];
  const indices: number[] = [];
  const columns = width + 2;
  for (let y = 0; y < height + 2; y += 1) {
    const v = y === height + 1 ? 1 : (y - 0.5) / height;
    for (let x = 0; x < columns; x += 1) {
      const u = x === width + 1 ? 1 : (x - 0.5) / width;
      positions.push({ x: u * outputWidth, y: v * outputHeight });
      if (x < columns - 1 && y < height + 1) {
        const i = y * columns + x;
        indices.push(i, i + 1, i + columns + 1, i, i + columns + 1, i + columns);
      }
    }
  }
  const result = { positions, indices, xs: axis(width, mapWidth), ys: axis(height, mapHeight) };
  cached = { key, grid: result };
  return result;
}

/** 작은 맵을 만들지 않고 각 미리보기 메시 꼭짓점에 같은 f32 좌표를 넣는다. */
export function buildPreviewMesh(input: WarpMeshInput): WarpMeshBand {
  const { map, sourceWidth, sourceHeight } = input;
  const width = Math.min(map.width, PREVIEW_MESH_MAX_WIDTH), height = Math.min(map.height, PREVIEW_MESH_MAX_HEIGHT);
  const fixed = grid(width, height, map.width, map.height, input.outputWidth, input.outputHeight);
  const columns = width + 2, rows = height + 2;
  const textures = pooledTextures(columns * rows);
  let index = 0;
  for (let y = 0; y < rows; y += 1) {
    const ay = fixed.ys[y], fy = ay.fraction;
    for (let x = 0; x < columns; x += 1) {
      const ax = fixed.xs[x], fx = ax.fraction;
      const a = (ay.lo * map.width + ax.lo) * 2, b = (ay.lo * map.width + ax.hi) * 2;
      const c = (ay.hi * map.width + ax.lo) * 2, d = (ay.hi * map.width + ax.hi) * 2;
      const topX = map.data[a] + (map.data[b] - map.data[a]) * fx;
      const bottomX = map.data[c] + (map.data[d] - map.data[c]) * fx;
      const topY = map.data[a + 1] + (map.data[b + 1] - map.data[a + 1]) * fx;
      const bottomY = map.data[c + 1] + (map.data[d + 1] - map.data[c + 1]) * fx;
      const su = Math.fround(ax.center + (topX + (bottomX - topX) * fy) - ax.origin);
      const sv = Math.fround(ay.center + (topY + (bottomY - topY) * fy) - ay.origin);
      if (!Number.isFinite(su) || !Number.isFinite(sv)) throw new Error("W 맵에 유효하지 않은 좌표가 있다");
      const point = textures[index++];
      point.x = (ax.vertex + su - ax.center) * sourceWidth;
      point.y = (ay.vertex + sv - ay.center) * sourceHeight;
    }
  }
  return { positions: fixed.positions, indices: fixed.indices, textures, startRow: 0, rows };
}

export function previewMapShapeValid(map: WarpMap): boolean {
  return Number.isInteger(map.width) && map.width > 0 && Number.isInteger(map.height) && map.height > 0 &&
    map.data instanceof Float32Array && map.data.length === map.width * map.height * 2 && Number.isFinite(map.heightScale);
}
