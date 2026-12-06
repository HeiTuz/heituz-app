/**
 * Pure raster steps behind a selection mask, on 8-bit single-channel maps (255 = inside). Nothing here touches the disk
 * or sharp, so the guarantees they give can be checked exactly:
 *  - `growRegion` is monotone in the radius and never loses a pixel of the input;
 *  - `featherRegion` is zero everywhere farther than its radius from the input (Chebyshev), so nothing outside the
 *    grown area is touched once the fade is used as an edit weight (for the even radii the edge table uses).
 */

const FAR = 1e20;

/** Felzenszwalb-Huttenlocher squared distance transform of one line. */
function distanceLine(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0; z[0] = -FAR; z[1] = FAR;
  for (let q = 1; q < n; q += 1) {
    let s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) { k -= 1; s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!); }
    k += 1; v[k] = q; z[k] = s; z[k + 1] = FAR;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1]! < q) k += 1;
    d[q] = (q - v[k]!) * (q - v[k]!) + f[v[k]!]!;
  }
}

/** Every pixel within `radius` (Euclidean) of a pixel that is 128 or more becomes 255; the rest 0. */
export function growRegion(region: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const grid = new Float64Array(width * height);
  for (let i = 0; i < grid.length; i += 1) grid[i] = region[i]! >= 128 ? 0 : FAR;
  const size = Math.max(width, height), line = new Float64Array(size), out = new Float64Array(size), v = new Int32Array(size), z = new Float64Array(size + 1);
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) line[y] = grid[y * width + x]!;
    distanceLine(line, height, out, v, z);
    for (let y = 0; y < height; y += 1) grid[y * width + x] = out[y]!;
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) line[x] = grid[y * width + x]!;
    distanceLine(line, width, out, v, z);
    for (let x = 0; x < width; x += 1) grid[y * width + x] = out[x]!;
  }
  const limit = radius * radius, result = new Uint8Array(width * height);
  for (let i = 0; i < result.length; i += 1) result[i] = grid[i]! <= limit ? 255 : 0;
  return result;
}

/** One box blur pass of `radius` along an axis; the border repeats its edge pixel, so a region touching the border stays full there. */
function boxPass(input: Uint8Array, width: number, height: number, radius: number, horizontal: boolean): Uint8Array {
  const out = new Uint8Array(input.length), lines = horizontal ? height : width, length = horizontal ? width : height, window = 2 * radius + 1;
  const at = (line: number, i: number) => input[horizontal ? line * width + Math.min(length - 1, Math.max(0, i)) : Math.min(length - 1, Math.max(0, i)) * width + line]!;
  for (let line = 0; line < lines; line += 1) {
    let sum = 0;
    for (let i = -radius; i <= radius; i += 1) sum += at(line, i);
    for (let i = 0; i < length; i += 1) {
      out[horizontal ? line * width + i : i * width + line] = Math.round(sum / window);
      sum += at(line, i + radius + 1) - at(line, i - radius);
    }
  }
  return out;
}

/** Fades the edge of a 0/255 map over `radius` pixels: two box passes per axis, each of half the radius, so the support is `2 * ceil(radius / 2)` pixels: exactly `radius` for the even radii the edge table uses. */
export function featherRegion(region: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return Uint8Array.from(region);
  const half = Math.ceil(radius / 2);
  let map: Uint8Array = region;
  for (let pass = 0; pass < 2; pass += 1) {
    map = boxPass(map, width, height, half, true);
    map = boxPass(map, width, height, half, false);
  }
  return map;
}

/** Pixel-wise maximum of an alpha map placed at (x, y) into a canvas; whatever falls outside the canvas is cut off. */
export function placeAlpha(canvas: Uint8Array, canvasWidth: number, canvasHeight: number, alpha: Uint8Array, width: number, height: number, x: number, y: number): void {
  for (let j = 0; j < height; j += 1) {
    const cy = y + j;
    if (cy < 0 || cy >= canvasHeight) continue;
    for (let i = 0; i < width; i += 1) {
      const cx = x + i;
      if (cx < 0 || cx >= canvasWidth) continue;
      const value = alpha[j * width + i]!;
      if (value > canvas[cy * canvasWidth + cx]!) canvas[cy * canvasWidth + cx] = value;
    }
  }
}

export function countInside(region: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < region.length; i += 1) if (region[i]! >= 128) n += 1;
  return n;
}
