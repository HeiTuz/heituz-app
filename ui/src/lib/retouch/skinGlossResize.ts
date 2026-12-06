export interface SkinGlossResizeInput {
  readonly grayscale: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly size?: number;
}

interface Axis {
  readonly first: Int32Array;
  readonly second: Int32Array;
  readonly low: Int16Array;
  readonly high: Int16Array;
}

function roundEven(value: number): number {
  const whole = Math.floor(value), fraction = value - whole;
  return fraction < 0.5 ? whole : fraction > 0.5 ? whole + 1 : whole + whole % 2;
}

function axis(source: number, target: number, horizontal: boolean): Axis {
  const first = new Int32Array(target), second = new Int32Array(target);
  const low = new Int16Array(target), high = new Int16Array(target);
  const scale = 1 / (target / source);
  for (let index = 0; index < target; index += 1) {
    const coordinate = Math.fround((index + 0.5) * scale - 0.5);
    let start = Math.floor(coordinate), fraction = Math.fround(coordinate - start);
    if (horizontal && (start < 0 || start >= source - 1)) {
      start = Math.max(0, Math.min(source - 1, start));
      fraction = 0;
    }
    first[index] = Math.max(0, Math.min(source - 1, start));
    second[index] = Math.max(0, Math.min(source - 1, start + 1));
    low[index] = roundEven(Math.fround(Math.fround(1 - fraction) * 2048));
    high[index] = roundEven(Math.fround(fraction * 2048));
  }
  return { first, second, low, high };
}

function horizontalRow(input: SkinGlossResizeInput, row: number, map: Axis, output: Int16Array): void {
  const start = row * input.width;
  for (let x = 0; x < output.length; x += 1) {
    const left = input.grayscale[start + (map.first[x] ?? 0)] ?? 0;
    const right = input.grayscale[start + (map.second[x] ?? 0)] ?? 0;
    output[x] = (left * (map.low[x] ?? 0) + right * (map.high[x] ?? 0)) >>> 4;
  }
}

function halfSize(input: SkinGlossResizeInput, size: number): Uint8Array {
  const result = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const index = 2 * y * input.width + 2 * x;
    const sum = (input.grayscale[index] ?? 0) + (input.grayscale[index + 1] ?? 0)
      + (input.grayscale[index + input.width] ?? 0) + (input.grayscale[index + input.width + 1] ?? 0);
    result[y * size + x] = (sum + 2) >>> 2;
  }
  return result;
}

export function resizeSkinGlossGrayscale(input: SkinGlossResizeInput): Uint8Array | null {
  const size = input.size ?? 1000;
  if (!Number.isInteger(size) || size < 1 || size > 1000
    || !Number.isInteger(input.width) || input.width < 1 || input.width > 4096
    || !Number.isInteger(input.height) || input.height < 1 || input.height > 4096
    || input.grayscale.length !== input.width * input.height) return null;
  if (input.width === size && input.height === size) return input.grayscale.slice();
  if (input.width === size * 2 && input.height === size * 2) return halfSize(input, size);
  const xs = axis(input.width, size, true), ys = axis(input.height, size, false);
  const result = new Uint8Array(size * size);
  let row0 = new Int16Array(size), row1 = new Int16Array(size), cached0 = -1, cached1 = -1;
  for (let y = 0; y < size; y += 1) {
    const first = ys.first[y] ?? 0, second = ys.second[y] ?? 0;
    if (first === cached1 && first !== cached0) {
      [row0, row1] = [row1, row0];
      [cached0, cached1] = [cached1, cached0];
    }
    if (first !== cached0) { horizontalRow(input, first, xs, row0); cached0 = first; }
    if (second !== first && second !== cached1) { horizontalRow(input, second, xs, row1); cached1 = second; }
    const next = second === first ? row0 : row1;
    for (let x = 0; x < size; x += 1) {
      const a = Math.floor((row0[x] ?? 0) * (ys.low[y] ?? 0) / 65536);
      const b = Math.floor((next[x] ?? 0) * (ys.high[y] ?? 0) / 65536);
      result[y * size + x] = (a + b + 2) >>> 2;
    }
  }
  return result;
}
