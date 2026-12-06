/**
 * texture 양성(+) 경로가 쓰는 pore material 텍스처 바이트. 정본
 * ui/src/lib/retouch/skinPoreMaterial.ts를 그대로 옮긴 순수 함수다. 시드가
 * 고정(20261018)이라 값은 매번 같고, CPU에서 만든 뒤 이미지로 올리는 데이터
 * 생산이다(제품 렌더 경로는 GPU다).
 */

const TARGET_MEAN = 121.6743;
const TARGET_STD = 20.8982;
const MIN_GRAY = 33;
const MAX_GRAY = 211;

function gaussianKernel(sigma: number): Float64Array {
  const radius = Math.ceil(sigma * 3);
  const kernel = new Float64Array(radius * 2 + 1);
  let total = 0;
  for (let offset = -radius; offset <= radius; offset += 1) {
    const weight = Math.exp(-(offset * offset) / (2 * sigma * sigma));
    kernel[offset + radius] = weight;
    total += weight;
  }
  for (let index = 0; index < kernel.length; index += 1) kernel[index] /= total;
  return kernel;
}

function blurAxis(source: Float32Array, size: number, kernel: Float64Array, horizontal: boolean): Float32Array {
  const result = new Float32Array(source.length);
  const radius = (kernel.length - 1) / 2;
  const padding = Math.ceil(radius / size) * size;
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    let value = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const sx = horizontal ? (x + k + padding) % size : x;
      const sy = horizontal ? y : (y + k + padding) % size;
      value += source[sy * size + sx] * kernel[k + radius];
    }
    result[y * size + x] = value;
  }
  return result;
}

function gaussianBlur(source: Float32Array, size: number, sigmaX: number, sigmaY: number): Float32Array {
  return blurAxis(blurAxis(source, size, gaussianKernel(sigmaX), true), size, gaussianKernel(sigmaY), false);
}

function randomGenerator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function whiteNoise(size: number, seed: number): Float32Array {
  const random = randomGenerator(seed);
  const values = new Float32Array(size * size);
  for (let index = 0; index < values.length; index += 2) {
    const u1 = Math.max(random(), Number.EPSILON);
    const u2 = random();
    const magnitude = Math.sqrt(-2 * Math.log(u1));
    values[index] = magnitude * Math.cos(2 * Math.PI * u2);
    if (index + 1 < values.length) values[index + 1] = magnitude * Math.sin(2 * Math.PI * u2);
  }
  return values;
}

function normalizeBandpass(noise: Float32Array, size: number): Float32Array {
  const narrow = gaussianBlur(noise, size, 1.5, 1.3);
  const broad = gaussianBlur(noise, size, 3, 2.6);
  const band = new Float32Array(noise.length);
  let mean = 0;
  for (let index = 0; index < band.length; index += 1) {
    band[index] = narrow[index] - broad[index];
    mean += band[index];
  }
  mean /= band.length;
  let variance = 0;
  for (const value of band) variance += (value - mean) ** 2;
  const scale = TARGET_STD / Math.sqrt(variance / band.length);
  for (let index = 0; index < band.length; index += 1) band[index] = (band[index] - mean) * scale + TARGET_MEAN;
  return band;
}

export function buildSkinPoreMaterial(options: { readonly size: number; readonly seed: number }): Uint8Array {
  const { size, seed } = options;
  if (!Number.isInteger(size) || size < 8 || size > 2048) throw new RangeError("size must be an integer from 8 to 2048");
  if (!Number.isFinite(seed) || !Number.isInteger(seed)) throw new RangeError("seed must be a finite integer");

  const gray = normalizeBandpass(whiteNoise(size, seed), size);
  const rgba = new Uint8Array(size * size * 4);
  for (let index = 0; index < gray.length; index += 1) {
    const value = Math.max(MIN_GRAY, Math.min(MAX_GRAY, Math.round(gray[index])));
    const offset = index * 4;
    rgba[offset] = value;
    rgba[offset + 1] = value;
    rgba[offset + 2] = value;
    rgba[offset + 3] = 255;
  }
  return rgba;
}
