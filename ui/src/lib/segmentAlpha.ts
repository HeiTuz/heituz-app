/**
 * The shape of a cut-out as a small grid of "is this point part of it": what picking a region by pressing on the picture needs. The cut-out
 * PNGs the segments answer lists carry the shape in their alpha channel; a grid of at most 512 px a side is enough to tell which one a
 * press landed on and keeps sixty cut-outs well under a few megabytes.
 */

export const ALPHA_GRID_MAX_SIDE = 512;
/** A point counts as part of the shape from this alpha (of 255) on. */
export const ALPHA_SOLID = 128;

export interface AlphaGrid {
  readonly width: number;
  readonly height: number;
  /** One alpha byte per cell, row by row. */
  readonly data: Uint8Array;
  /** Cells at or above `ALPHA_SOLID`. */
  readonly solid: number;
}

/** The grid size for a cut-out of `width`×`height`: its own size when it is small, otherwise scaled down to `max` on the longer side. */
export function alphaGridSize(width: number, height: number, max = ALPHA_GRID_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The alpha grid of already scaled RGBA bytes (`width * height * 4` of them). */
export function alphaGridFromRgba(rgba: ArrayLike<number>, width: number, height: number): AlphaGrid {
  const data = new Uint8Array(width * height);
  let solid = 0;
  for (let cell = 0; cell < data.length; cell += 1) {
    const alpha = rgba[cell * 4 + 3] ?? 0;
    data[cell] = alpha;
    if (alpha >= ALPHA_SOLID) solid += 1;
  }
  return { width, height, data, solid };
}

/** Whether the point (`fx`, `fy` as fractions 0..1 of the cut-out's own box) is part of the shape. Outside the box: no. */
export function isSolidAt(grid: AlphaGrid, fx: number, fy: number): boolean {
  if (!(fx >= 0 && fx < 1 && fy >= 0 && fy < 1)) return false;
  const x = Math.min(grid.width - 1, Math.floor(fx * grid.width)), y = Math.min(grid.height - 1, Math.floor(fy * grid.height));
  return (grid.data[y * grid.width + x] ?? 0) >= ALPHA_SOLID;
}

/** The share (0..1) of the cut-out's own box that is part of the shape. */
export const solidShare = (grid: AlphaGrid): number => grid.solid / (grid.width * grid.height);

/** Reads the shape of the cut-out PNG at `url` (a same-origin library file). Rejects when the file cannot be read or decoded. */
export async function loadAlphaGrid(url: string, signal?: AbortSignal): Promise<AlphaGrid> {
  const response = await fetch(url, signal ? { signal } : undefined);
  if (!response.ok) throw new Error(`segment_shape_${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const size = alphaGridSize(bitmap.width, bitmap.height), canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("segment_shape_canvas");
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    return alphaGridFromRgba(context.getImageData(0, 0, size.width, size.height).data, size.width, size.height);
  } finally { bitmap.close(); }
}

/** Reads the shapes of many cut-outs a few at a time (a request per cut-out would otherwise all start at once). One that cannot be read is left out. */
export async function loadAlphaGrids(
  urls: ReadonlyMap<number, string>, signal: AbortSignal, onGrid: (index: number, grid: AlphaGrid) => void, parallel = 6,
): Promise<void> {
  const queue = [...urls];
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next && !signal.aborted; next = queue.shift()) {
      try { onGrid(next[0], await loadAlphaGrid(next[1], signal)); } catch { /* the cut-out stays pickable from the list only */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker));
}
