const MIN_JACOBIAN = 0.25;
const GAIN_STEP = 0.05;

function minJacobian(map: Float32Array, width: number, height: number): number {
  const at = (px: number, py: number, axis: number) => map[(py * width + px) * 2 + axis];
  let lowest = Infinity;
  for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) {
    const xx = (at(x + 1, y, 0) - at(x - 1, y, 0)) * width / 2, xy = (at(x, y + 1, 0) - at(x, y - 1, 0)) * height / 2;
    const yx = (at(x + 1, y, 1) - at(x - 1, y, 1)) * width / 2, yy = (at(x, y + 1, 1) - at(x, y - 1, 1)) * height / 2;
    lowest = Math.min(lowest, xx * yy - xy * yx);
  }
  return lowest;
}

/**
 * Individually safe face edits can multiply into a fold at extreme slider combinations. Only then the whole face
 * displacement is eased toward `before`: a uniform gain adds no new gradient, where a local one would tear the map.
 * A map already above the limit stays byte-identical.
 *
 * Returns the gain that was kept: 1 when nothing was eased, a value in (0, 1) when the face effect was scaled down to
 * that fraction, and 0 when no gain was safe and the whole face effect was dropped. The caller decides what to show.
 */
export function relaxFolds(data: Float32Array, before: Float32Array, width: number, height: number): number {
  const limit = Math.min(MIN_JACOBIAN, minJacobian(before, width, height));
  if (minJacobian(data, width, height) >= limit) return 1;
  const target = data.slice();
  for (let gain = 1 - GAIN_STEP; gain > 0; gain -= GAIN_STEP) {
    for (let i = 0; i < data.length; i += 1) data[i] = before[i] + (target[i] - before[i]) * gain;
    if (minJacobian(data, width, height) >= limit) return gain < GAIN_STEP / 2 ? 0 : gain;
  }
  data.set(before);
  return 0;
}
