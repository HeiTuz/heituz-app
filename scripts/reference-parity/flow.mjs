// Dense backward displacement between an original and a warped copy, on a regular grid.
// For each grid cell p of the warped image, finds q in the original whose window matches best and reports q - p: the same
// convention as the retouch backward map ("output position -> source position"). Coarse-to-fine block matching over a
// three-level pyramid with a parabolic sub-pixel refinement. Plain JS, deterministic, no dependencies besides sharp for IO.
import sharp from "sharp";

/** Grayscale float image. */
export async function loadGray(path) {
  const { data, info } = await sharp(path).removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  const out = new Float32Array(info.width * info.height);
  for (let i = 0; i < out.length; i += 1) out[i] = data[i * info.channels];
  return { data: out, width: info.width, height: info.height };
}

function downsample(img) {
  const width = Math.floor(img.width / 2);
  const height = Math.floor(img.height / 2);
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = 2 * y * img.width + 2 * x;
      data[y * width + x] = (img.data[i] + img.data[i + 1] + img.data[i + img.width] + img.data[i + img.width + 1]) / 4;
    }
  }
  return { data, width, height };
}

function blur(img) {
  // 1-2-1 separable, enough to tame sensor noise before SSD.
  const { width, height } = img;
  const tmp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const l = img.data[y * width + Math.max(0, x - 1)];
      const r = img.data[y * width + Math.min(width - 1, x + 1)];
      tmp[y * width + x] = (l + 2 * img.data[y * width + x] + r) / 4;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const u = tmp[Math.max(0, y - 1) * width + x];
      const d = tmp[Math.min(height - 1, y + 1) * width + x];
      out[y * width + x] = (u + 2 * tmp[y * width + x] + d) / 4;
    }
  }
  return { data: out, width, height };
}

function ssd(a, b, ax, ay, bx, by, half) {
  let sum = 0;
  for (let dy = -half; dy <= half; dy += 1) {
    const ra = (ay + dy) * a.width;
    const rb = (by + dy) * b.width;
    for (let dx = -half; dx <= half; dx += 1) {
      const d = a.data[ra + ax + dx] - b.data[rb + bx + dx];
      sum += d * d;
    }
  }
  return sum;
}

/** Smaller eigenvalue of the mean structure tensor in a (2*half+1)^2 window: low on flat skin where matching is unreliable. */
function texture(img, x, y, half) {
  if (x < half + 1 || y < half + 1 || x >= img.width - half - 1 || y >= img.height - half - 1) return 0;
  let a = 0;
  let b = 0;
  let c = 0;
  for (let dy = -half; dy <= half; dy += 1) {
    for (let dx = -half; dx <= half; dx += 1) {
      const i = (y + dy) * img.width + x + dx;
      const gx = (img.data[i + 1] - img.data[i - 1]) / 2;
      const gy = (img.data[i + img.width] - img.data[i - img.width]) / 2;
      a += gx * gx; b += gx * gy; c += gy * gy;
    }
  }
  const n = (2 * half + 1) ** 2;
  a /= n; b /= n; c /= n;
  return (a + c) / 2 - Math.sqrt(((a - c) / 2) ** 2 + b * b);
}

/** Best integer offset in [-radius, radius]^2 around (gx, gy) plus a sub-pixel parabola; null near borders. */
function match(edited, original, x, y, gx, gy, radius, half) {
  if (x < half || y < half || x >= edited.width - half || y >= edited.height - half) return null;
  let best = Infinity;
  let bx = 0;
  let by = 0;
  const cost = new Map();
  for (let sy = -radius; sy <= radius; sy += 1) {
    for (let sx = -radius; sx <= radius; sx += 1) {
      const qx = x + gx + sx;
      const qy = y + gy + sy;
      if (qx < half || qy < half || qx >= original.width - half || qy >= original.height - half) continue;
      const value = ssd(edited, original, x, y, qx, qy, half);
      cost.set(sx * 1000 + sy, value);
      if (value < best || (value === best && Math.abs(sx) + Math.abs(sy) < Math.abs(bx) + Math.abs(by))) { best = value; bx = sx; by = sy; }
    }
  }
  if (best === Infinity) return null;
  const sub = (minus, center, plus) => {
    if (minus === undefined || plus === undefined) return 0;
    const denom = minus - 2 * center + plus;
    return denom > 0 ? Math.max(-0.5, Math.min(0.5, (minus - plus) / (2 * denom))) : 0;
  };
  return {
    dx: gx + bx + sub(cost.get((bx - 1) * 1000 + by), best, cost.get((bx + 1) * 1000 + by)),
    dy: gy + by + sub(cost.get(bx * 1000 + by - 1), best, cost.get(bx * 1000 + by + 1)),
    cost: best / ((2 * half + 1) ** 2),
  };
}

/**
 * @param {{data: Float32Array, width: number, height: number}} original
 * @param {{data: Float32Array, width: number, height: number}} edited same size as original
 * @param {{step?: number, roi?: [number, number, number, number], half?: number, radius?: number, minTexture?: number}} options
 *   step: grid spacing in full-resolution pixels; roi: [x0, y0, x1, y1] limits the grid; minTexture: cells whose window
 *   in the warped image is flatter than this (structure tensor, gray levels^2) are left invalid.
 * @returns {{step: number, cols: number, rows: number, x0: number, y0: number, dx: Float32Array, dy: Float32Array, valid: Uint8Array}}
 */
export function estimateFlow(original, edited, { step = 8, roi = null, half = 5, radius = 3, minTexture = 4, levels = 3 } = {}) {
  if (original.width !== edited.width || original.height !== edited.height) throw new Error("size mismatch");
  const pyramidA = [blur(original)];
  const pyramidB = [blur(edited)];
  for (let i = 1; i < levels; i += 1) { pyramidA.push(downsample(pyramidA[i - 1])); pyramidB.push(downsample(pyramidB[i - 1])); }
  const [x0, y0, x1, y1] = roi ?? [0, 0, original.width, original.height];
  const cols = Math.max(1, Math.floor((x1 - x0) / step));
  const rows = Math.max(1, Math.floor((y1 - y0) / step));
  const dx = new Float32Array(cols * rows);
  const dy = new Float32Array(cols * rows);
  const valid = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const px = x0 + c * step + step / 2;
      const py = y0 + r * step + step / 2;
      let gx = 0;
      let gy = 0;
      let ok = texture(pyramidB[0], Math.round(px), Math.round(py), half) >= minTexture;
      for (let level = levels - 1; ok && level >= 0; level -= 1) {
        const scale = 2 ** level;
        const found = match(pyramidB[level], pyramidA[level], Math.round(px / scale), Math.round(py / scale), Math.round(gx / scale), Math.round(gy / scale), radius, half);
        if (!found) { ok = false; break; }
        gx = found.dx * scale;
        gy = found.dy * scale;
      }
      const i = r * cols + c;
      if (ok) { dx[i] = gx; dy[i] = gy; valid[i] = 1; }
    }
  }
  return { step, cols, rows, x0, y0, dx, dy, valid };
}

/** Bilinear sample of a flow field at full-resolution (x, y); null outside the grid. */
export function sampleFlow(flow, x, y) {
  const fx = (x - flow.x0) / flow.step - 0.5;
  const fy = (y - flow.y0) / flow.step - 0.5;
  if (fx < 0 || fy < 0 || fx > flow.cols - 1 || fy > flow.rows - 1) return null;
  const c = Math.min(flow.cols - 2, Math.floor(fx));
  const r = Math.min(flow.rows - 2, Math.floor(fy));
  const tx = fx - c;
  const ty = fy - r;
  const at = (arr, cc, rr) => arr[rr * flow.cols + cc];
  const lerp = (arr) => (at(arr, c, r) * (1 - tx) + at(arr, c + 1, r) * tx) * (1 - ty) + (at(arr, c, r + 1) * (1 - tx) + at(arr, c + 1, r + 1) * tx) * ty;
  return { dx: lerp(flow.dx), dy: lerp(flow.dy) };
}

/** End-point error summary of `ours` against `reference` over cells where the reference moves more than `minMove` px. */
export function compareFlows(reference, ours, minMove = 0.5) {
  const errors = [];
  let dot = 0;
  let normRef = 0;
  let normOurs = 0;
  let sumRef = 0;
  let sumOurs = 0;
  for (let i = 0; i < reference.dx.length; i += 1) {
    if (!reference.valid[i] || !ours.valid[i]) continue;
    const rx = reference.dx[i];
    const ry = reference.dy[i];
    const magnitude = Math.hypot(rx, ry);
    if (magnitude <= minMove) continue;
    const ox = ours.dx[i];
    const oy = ours.dy[i];
    errors.push(Math.hypot(ox - rx, oy - ry));
    dot += rx * ox + ry * oy;
    normRef += rx * rx + ry * ry;
    normOurs += ox * ox + oy * oy;
    sumRef += magnitude;
    sumOurs += Math.hypot(ox, oy);
  }
  if (!errors.length) return { cells: 0 };
  errors.sort((a, b) => a - b);
  return {
    cells: errors.length,
    epeMedian: errors[Math.floor(errors.length / 2)],
    epeP90: errors[Math.floor(errors.length * 0.9)],
    refMean: sumRef / errors.length,
    relative: errors.reduce((s, e) => s + e, 0) / sumRef,
    cosine: dot / Math.sqrt(normRef * normOurs || 1),
    magnitudeRatio: sumOurs / sumRef,
  };
}

/**
 * The same grid read from an engine backward map ({ width, height, heightScale, data } with normalized source x/y per
 * cell, see harness warpField) for an image of `imageWidth` x `imageHeight`; a null map is the identity.
 */
export function flowFromWarpMap(map, imageWidth, imageHeight, grid) {
  const dx = new Float32Array(grid.cols * grid.rows);
  const dy = new Float32Array(grid.cols * grid.rows);
  const valid = new Uint8Array(grid.cols * grid.rows).fill(1);
  if (!map) return { ...grid, dx, dy, valid };
  const outHeight = imageHeight * (map.heightScale ?? 1);
  const at = (ix, iy, axis) => map.data[(Math.min(map.height - 1, Math.max(0, iy)) * map.width + Math.min(map.width - 1, Math.max(0, ix))) * 2 + axis];
  for (let r = 0; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.cols; c += 1) {
      const px = grid.x0 + c * grid.step + grid.step / 2;
      const py = grid.y0 + r * grid.step + grid.step / 2;
      const fx = px / imageWidth * map.width - 0.5;
      const fy = py / outHeight * map.height - 0.5;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const tx = fx - ix;
      const ty = fy - iy;
      const value = (axis) => (at(ix, iy, axis) * (1 - tx) + at(ix + 1, iy, axis) * tx) * (1 - ty) + (at(ix, iy + 1, axis) * (1 - tx) + at(ix + 1, iy + 1, axis) * tx) * ty;
      dx[r * grid.cols + c] = value(0) * imageWidth - px;
      dy[r * grid.cols + c] = value(1) * imageHeight - py;
    }
  }
  return { ...grid, dx, dy, valid };
}
