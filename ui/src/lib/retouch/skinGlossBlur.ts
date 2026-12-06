export interface SkinGlossBlurInput {
  readonly mask: Uint8Array;
  readonly size: number;
  readonly radius: number;
}

function blurLine(source: Uint8Array, target: Uint8Array, start: number, stride: number,
  size: number, radius: number, prefix: Float64Array, boxes: Float64Array): void {
  const window = radius + 1;
  prefix[0] = 0;
  boxes[0] = 0;
  for (let index = 0; index < size + 2 * radius; index += 1) {
    const sample = Math.max(0, Math.min(size - 1, index - radius));
    prefix[index + 1] = (prefix[index] ?? 0) + (source[start + sample * stride] ?? 0);
  }
  for (let index = 0; index < size + radius; index += 1) {
    boxes[index + 1] = (boxes[index] ?? 0) + (prefix[index + window] ?? 0) - (prefix[index] ?? 0);
  }
  for (let index = 0; index < size; index += 1) {
    const sum = (boxes[index + window] ?? 0) - (boxes[index] ?? 0);
    target[start + index * stride] = Math.floor(sum / (window * window));
  }
}

export function blurSkinGlossMask(input: SkinGlossBlurInput): Uint8Array | null {
  const { mask, size } = input;
  if (!Number.isInteger(size) || size < 1 || size > 1000 || mask.length !== size * size
    || !Number.isSafeInteger(input.radius) || input.radius < 0) return null;
  const radius = Math.min(input.radius, Math.max(0, Math.floor((size - 2) / 4)));
  if (radius === 0) return mask;
  const prefix = new Float64Array(size + 2 * radius + 1);
  const boxes = new Float64Array(size + radius + 1);
  const horizontal = new Uint8Array(mask.length);
  const result = new Uint8Array(mask.length);
  for (let row = 0; row < size; row += 1) blurLine(mask, horizontal, row * size, 1, size, radius, prefix, boxes);
  for (let column = 0; column < size; column += 1) blurLine(horizontal, result, column, size, size, radius, prefix, boxes);
  return result;
}
