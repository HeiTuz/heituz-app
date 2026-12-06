export function convertSkinGlossGrayscale(pixels: Uint8Array | Uint8ClampedArray, channels: 3 | 4): Uint8Array | null {
  if ((channels !== 3 && channels !== 4) || pixels.length % channels !== 0 || pixels.length / channels > 4096 * 4096) return null;
  const grayscale = new Uint8Array(pixels.length / channels);
  for (let index = 0; index < grayscale.length; index += 1) {
    const offset = index * channels;
    grayscale[index] = ((pixels[offset] ?? 0) * 9798 + (pixels[offset + 1] ?? 0) * 19235
      + (pixels[offset + 2] ?? 0) * 3735 + 16384) >>> 15;
  }
  return grayscale;
}
