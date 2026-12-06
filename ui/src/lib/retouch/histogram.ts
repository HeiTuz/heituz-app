export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  /** Number of opaque pixels counted. */
  total: number;
  /** Largest bin over all four channels, for scaling the drawing. */
  max: number;
}

/** 256-bin histograms of straight RGBA bytes; fully transparent pixels are ignored. */
export function computeHistogram(data: ArrayLike<number>): HistogramData {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    r[data[i]] += 1;
    g[data[i + 1]] += 1;
    b[data[i + 2]] += 1;
    luma[Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2])] += 1;
    total += 1;
  }
  let max = 0;
  for (let i = 0; i < 256; i += 1) max = Math.max(max, r[i], g[i], b[i], luma[i]);
  return { r, g, b, luma, total, max };
}
