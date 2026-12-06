/**
 * Smallest Jacobian determinant of the backward map `data` + s * delta over the grid, in source pixels per output pixel.
 * `data` holds normalized source positions and `delta` source-pixel moves, so moves are judged on the warp they join.
 */
function minJacobian(data: Float32Array, delta: Float32Array | Float64Array, width: number, height: number, W: number, H: number, s: number): number {
  let lowest = Infinity;
  const cellX = W / width, cellY = H / height;
  for (let y = 0; y < height - 1; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const i = (y * width + x) * 2, r = i + 2, d = i + width * 2;
      const px = (k: number) => data[k] * W + s * delta[k], py = (k: number) => data[k + 1] * H + s * delta[k + 1];
      const a = (px(r) - px(i)) / cellX, b = (px(d) - px(i)) / cellY;
      const c = (py(r) - py(i)) / cellX, e = (py(d) - py(i)) / cellY;
      lowest = Math.min(lowest, a * e - b * c);
    }
  }
  return lowest;
}

/** 1 when adding `delta` keeps `minimum` (or what the map already had, if lower); otherwise the largest scale that does. */
export function foldFreeScale(data: Float32Array, delta: Float32Array | Float64Array, width: number, height: number, W: number, H: number, minimum: number): number {
  const floor = Math.min(minimum, minJacobian(data, delta, width, height, W, H, 0));
  if (minJacobian(data, delta, width, height, W, H, 1) >= floor) return 1;
  let low = 0, high = 1;
  for (let step = 0; step < 12; step += 1) {
    const mid = (low + high) / 2;
    if (minJacobian(data, delta, width, height, W, H, mid) >= floor) low = mid; else high = mid;
  }
  return low;
}
