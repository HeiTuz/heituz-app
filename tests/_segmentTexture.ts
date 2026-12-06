import sharp from 'sharp';

/** Small deterministic generator, so every texture below is the same on every run and machine. */
export function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RawImage { width: number; height: number; channels: 3 | 4; data: Buffer }

/** RGB texture with smooth colour fields, hard-edged blobs and per-pixel noise: something a real photo's pixels behave like. */
export function texturedRgb(width: number, height: number, seed: number): RawImage {
  const random = prng(seed), data = Buffer.alloc(width * height * 3);
  const blobs = Array.from({ length: 14 }, () => ({ x: random() * width, y: random() * height, r: 8 + random() * 30,
    color: [random() * 255, random() * 255, random() * 255] }));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 3;
      const base = [60 + 120 * Math.sin(x / 31 + seed) ** 2, 70 + 110 * Math.cos(y / 23 + seed) ** 2, 90 + 80 * Math.sin((x + y) / 41) ** 2];
      const blob = blobs.find(b => (x - b.x) ** 2 + (y - b.y) ** 2 < b.r ** 2);
      for (let c = 0; c < 3; c += 1) data[o + c] = Math.max(0, Math.min(255, Math.round((blob ? blob.color[c]! : base[c]!) + (random() - 0.5) * 24)));
    }
  }
  return { width, height, channels: 3, data };
}

export function flatRgb(width: number, height: number, value = 128): RawImage {
  return { width, height, channels: 3, data: Buffer.alloc(width * height * 3, value) };
}

/** Frame made of one repeated tile. */
export function tiledRgb(width: number, height: number, tile: number, seed: number): RawImage {
  const base = texturedRgb(tile, tile, seed), data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    base.data.copy(data, (y * width + x) * 3, ((y % tile) * tile + (x % tile)) * 3, ((y % tile) * tile + (x % tile)) * 3 + 3);
  }
  return { width, height, channels: 3, data };
}

/** Cuts an elliptical RGBA piece (alpha 255 inside, 0 outside, a soft one-pixel rim) out of an RGB frame at (x, y). */
export function ellipseCrop(frame: RawImage, x: number, y: number, width: number, height: number, options: { zeroHidden?: boolean } = {}): RawImage {
  const data = Buffer.alloc(width * height * 4);
  for (let j = 0; j < height; j += 1) {
    for (let i = 0; i < width; i += 1) {
      const d = ((i + 0.5 - width / 2) / (width / 2)) ** 2 + ((j + 0.5 - height / 2) / (height / 2)) ** 2;
      const alpha = d <= 0.85 ? 255 : d <= 1 ? 160 : 0, o = (j * width + i) * 4, f = ((y + j) * frame.width + x + i) * 3;
      if (alpha === 0 && options.zeroHidden) { data.writeUInt32LE(0, o); continue; }
      data[o] = frame.data[f]!; data[o + 1] = frame.data[f + 1]!; data[o + 2] = frame.data[f + 2]!; data[o + 3] = alpha;
    }
  }
  return { width, height, channels: 4, data };
}

export async function pngOf(image: RawImage): Promise<Buffer> {
  return sharp(image.data, { raw: { width: image.width, height: image.height, channels: image.channels } }).png().toBuffer();
}

/** The frame as a q70 JPEG would hand it back, decoded to RGB. */
export async function viaJpeg(frame: RawImage, quality = 70): Promise<RawImage> {
  const jpeg = await sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 3 } }).jpeg({ quality }).toBuffer();
  const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, channels: 3, data };
}
