// Pixel measurements of result images for the live matrix judge: size, format
// signature, alpha share, colour bins of the reference tiles, red/blue counts, and the mean difference outside an edit mask.
// sharp only; nothing here touches the network.
import sharp from 'sharp';

// Counting runs on a copy no larger than this, so a 4k result costs about as much as a 1k one.
const RAW_SIDE = 1024;
export const ALPHA_CUTOFF = 16;
export const TRANSPARENT_SHARE = 0.05;
export const BIN_HALF_WIDTH = 8;
export const BIN_MIN_SHARE = 0.005;
const SATURATION_MIN = 0.4;

/** png | jpeg | webp from the first bytes (2.3), or null. */
export function signatureOf(bytes) {
  const b = Buffer.from(bytes.subarray(0, 12));
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Hue in degrees [0,360) and saturation [0,1] of an 8-bit RGB triple. */
export function hueSaturation(r, g, b) {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return { hue: 0, sat: 0 };
  let hue;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  hue *= 60;
  return { hue: hue < 0 ? hue + 360 : hue, sat: d / max };
}

const hueDistance = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};

/** Pixel counts over RGBA bytes: transparent (alpha < 16), red (345°~15°), blue (200°~250°) and one bin per tile hue (±8°). Pixels with saturation < 0.4 count for no colour. */
export function countPixels(data, tileHues) {
  const counts = { transparent: 0, red: 0, blue: 0, bins: tileHues.map(() => 0) };
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < ALPHA_CUTOFF) { counts.transparent += 1; continue; }
    const { hue, sat } = hueSaturation(data[i], data[i + 1], data[i + 2]);
    if (sat < SATURATION_MIN) continue;
    if (hue >= 345 || hue <= 15) counts.red += 1;
    else if (hue >= 200 && hue <= 250) counts.blue += 1;
    for (let t = 0; t < tileHues.length; t += 1) if (hueDistance(hue, tileHues[t]) <= BIN_HALF_WIDTH) counts.bins[t] += 1;
  }
  return counts;
}

export function alphaState(hasAlpha, share) {
  if (!hasAlpha || share === 0) return 'opaque';
  return share >= TRANSPARENT_SHARE ? 'transparent' : 'partial';
}

/**
 * @param {Buffer} bytes
 * @param {{ tileHues?: number[] }} [options] hues (degrees) of the reference tiles whose bins are counted
 */
export async function analyzeImage(bytes, { tileHues = [] } = {}) {
  const meta = await sharp(bytes).metadata();
  const raw = await sharp(bytes).ensureAlpha()
    .resize({ width: RAW_SIDE, height: RAW_SIDE, fit: 'inside', withoutEnlargement: true, kernel: 'nearest' })
    .raw().toBuffer({ resolveWithObject: true });
  const total = raw.info.width * raw.info.height;
  const counts = countPixels(raw.data, tileHues);
  const share = counts.transparent / total;
  return {
    width: meta.width, height: meta.height, bytes: bytes.length, signature: signatureOf(bytes), hasAlpha: Boolean(meta.hasAlpha),
    alphaShare: share, alphaState: alphaState(Boolean(meta.hasAlpha), share), red: counts.red, blue: counts.blue,
    colorBins: { hues: tileHues, counts: counts.bins, used: counts.bins.filter((n) => n / total >= BIN_MIN_SHARE).length },
  };
}

/**
 * Mean RGB difference (0~255) between the result and the source over the pixels the mask leaves alone (mask alpha >= 128).
 * The result is resampled to the source size first. null when the mask protects nothing.
 */
export async function regionMeanDiff(resultBytes, sourceBytes, maskBytes) {
  const src = await sharp(sourceBytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = src.info;
  const result = await sharp(resultBytes).removeAlpha().resize(width, height, { fit: 'fill' }).raw().toBuffer();
  const mask = await sharp(maskBytes).ensureAlpha().resize(width, height, { fit: 'fill', kernel: 'nearest' }).extractChannel(3).raw().toBuffer();
  let sum = 0;
  let pixels = 0;
  for (let p = 0; p < mask.length; p += 1) {
    if (mask[p] < 128) continue;
    pixels += 1;
    const i = p * 3;
    sum += (Math.abs(result[i] - src.data[i]) + Math.abs(result[i + 1] - src.data[i + 1]) + Math.abs(result[i + 2] - src.data[i + 2])) / 3;
  }
  return pixels ? { mean: sum / pixels, pixels } : null;
}
