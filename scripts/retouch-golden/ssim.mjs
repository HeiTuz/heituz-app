// SSIM on the OKLab L channel (design 20261201 D-1, W7): 11x11 Gaussian window (sigma 1.5), K1 .01, K2 .03, dynamic
// range 1 (L is 0..1). Only windows fully inside the image count ("valid" mode), so the map is (w-10) x (h-10).
// Report-only metric; it returns the mean and the minimum window value.
import { srgb8ToOklab } from "./oklab.mjs";

export const SSIM_WINDOW = 11;
const SIGMA = 1.5, C1 = (0.01) ** 2, C2 = (0.03) ** 2;
const KERNEL = (() => {
  const half = (SSIM_WINDOW - 1) / 2;
  const k = Float64Array.from({ length: SSIM_WINDOW }, (_, i) => Math.exp(-((i - half) ** 2) / (2 * SIGMA * SIGMA)));
  const sum = k.reduce((a, b) => a + b, 0);
  return k.map((v) => v / sum);
})();

/** L channel (Float64Array, one value per pixel) of interleaved 8-bit sRGB pixels with 3 or 4 channels. */
export function oklabLChannel(pixels, channels) {
  const n = Math.floor(pixels.length / channels), out = new Float64Array(n);
  for (let p = 0; p < n; p += 1) out[p] = srgb8ToOklab(pixels[p * channels], pixels[p * channels + 1], pixels[p * channels + 2])[0];
  return out;
}

/** Separable valid-mode Gaussian blur: output is (w-10) x (h-10). */
function blur(src, w, h) {
  const ow = w - SSIM_WINDOW + 1, oh = h - SSIM_WINDOW + 1, tmp = new Float64Array(ow * h), out = new Float64Array(ow * oh);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < ow; x += 1) {
    let acc = 0;
    for (let k = 0; k < SSIM_WINDOW; k += 1) acc += KERNEL[k] * src[y * w + x + k];
    tmp[y * ow + x] = acc;
  }
  for (let y = 0; y < oh; y += 1) for (let x = 0; x < ow; x += 1) {
    let acc = 0;
    for (let k = 0; k < SSIM_WINDOW; k += 1) acc += KERNEL[k] * tmp[(y + k) * ow + x];
    out[y * ow + x] = acc;
  }
  return out;
}

/** SSIM of two equally sized L channels. Returns { mean, min }, or null when the image is smaller than the window. */
export function ssimL(a, b, width, height) {
  if (width < SSIM_WINDOW || height < SSIM_WINDOW) return null;
  if (a.length !== width * height || b.length !== a.length) throw new RangeError("ssimL: channel length does not match width x height");
  const mul = (x, y) => x.map((v, i) => v * y[i]);
  const muA = blur(a, width, height), muB = blur(b, width, height);
  const eAA = blur(mul(a, a), width, height), eBB = blur(mul(b, b), width, height), eAB = blur(mul(a, b), width, height);
  let total = 0, min = Infinity;
  for (let i = 0; i < muA.length; i += 1) {
    const varA = eAA[i] - muA[i] * muA[i], varB = eBB[i] - muB[i] * muB[i], cov = eAB[i] - muA[i] * muB[i];
    const v = ((2 * muA[i] * muB[i] + C1) * (2 * cov + C2)) / ((muA[i] ** 2 + muB[i] ** 2 + C1) * (varA + varB + C2));
    total += v;
    if (v < min) min = v;
  }
  return { mean: total / muA.length, min };
}
