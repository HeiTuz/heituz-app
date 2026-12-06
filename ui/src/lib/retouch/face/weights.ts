import type { SegmentationMasks } from "../detectTypes";
import { composeHandles, type Handle } from "./handle";
import { faceMaskWeight, probability, smooth } from "./mask";

const GRID = 128;
const SOFTEN = 0.35;
const MIN_JACOBIAN = 0.3;
const DAMP_ROUNDS = 8;
const GAIN_ROUNDS = 5;
const GAIN_FLOOR = 0.4;

/** Weight grid cells across the handle bounding box; fold limiting works on this coarse grid. */
export interface WeightGrid {
  left: number; top: number; cw: number; ch: number; nx: number; ny: number; w: Float32Array;
}

function passAlong(src: Float32Array, nx: number, ny: number, r: number, vertical: boolean, mode: "min" | "max" | "mean"): Float32Array {
  const out = new Float32Array(src.length);
  const len = vertical ? ny : nx;
  const lines = vertical ? nx : ny;
  const at = (line: number, k: number) => (vertical ? src[k * nx + line] : src[line * nx + k]);
  if (mode === "mean") {
    for (let line = 0; line < lines; line += 1) {
      let sum = 0;
      for (let j = -r; j <= r; j += 1) sum += at(line, Math.max(0, Math.min(len - 1, j)));
      for (let k = 0; k < len; k += 1) {
        out[vertical ? k * nx + line : line * nx + k] = Math.max(0, Math.min(1, sum / (2 * r + 1)));
        sum -= at(line, Math.max(0, k - r));
        sum += at(line, Math.min(len - 1, k + r + 1));
      }
    }
    return out;
  }
  for (let line = 0; line < lines; line += 1) for (let k = 0; k < len; k += 1) {
    let acc = mode === "min" ? Infinity : 0;
    for (let j = k - r; j <= k + r; j += 1) {
      const v = at(line, Math.max(0, Math.min(len - 1, j)));
      acc = mode === "min" ? Math.min(acc, v) : Math.max(acc, v);
    }
    out[vertical ? k * nx + line : line * nx + k] = acc;
  }
  return out;
}

function filter2d(w: Float32Array, nx: number, ny: number, rx: number, ry: number, mode: "min" | "max" | "mean"): Float32Array {
  return passAlong(passAlong(w, nx, ny, rx, false, mode), nx, ny, ry, true, mode);
}

function gridDisplacement(grid: WeightGrid, handles: readonly Handle[], i: number, j: number): [number, number] {
  const w = grid.w[j * grid.nx + i];
  if (w === 0) return [0, 0];
  const x = grid.left + (i + 0.5) * grid.cw;
  const y = grid.top + (j + 0.5) * grid.ch;
  const [sx, sy] = composeHandles(x, y, handles);
  return [(sx - x) * w, (sy - y) * w];
}

function displacementField(grid: WeightGrid, handles: readonly Handle[]): [Float32Array, Float32Array] {
  const { nx, ny } = grid;
  const dx = new Float32Array(nx * ny);
  const dy = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
    [dx[j * nx + i], dy[j * nx + i]] = gridDisplacement(grid, handles, i, j);
  }
  return [dx, dy];
}

function jacobianAt(grid: WeightGrid, dx: Float32Array, dy: Float32Array, k: number): number {
  const { nx } = grid;
  const a = 1 + (dx[k + 1] - dx[k - 1]) / (2 * grid.cw);
  const b = (dx[k + nx] - dx[k - nx]) / (2 * grid.ch);
  const c = (dy[k + 1] - dy[k - 1]) / (2 * grid.cw);
  const d = 1 + (dy[k + nx] - dy[k - nx]) / (2 * grid.ch);
  return a * d - b * c;
}

function minJacobianOf(grid: WeightGrid, handles: readonly Handle[]): number {
  const [dx, dy] = displacementField(grid, handles);
  let min = Infinity;
  for (let j = 1; j < grid.ny - 1; j += 1) for (let i = 1; i < grid.nx - 1; i += 1) {
    min = Math.min(min, jacobianAt(grid, dx, dy, j * grid.nx + i));
  }
  return min;
}

function scaleHandle(h: Handle, g: number): Handle {
  return { ...h, dx: h.dx * g, dy: h.dy * g, scale: h.scale * g, m: h.m && (h.m.map((v) => v * g) as unknown as Handle["m"]) };
}

/**
 * Many keys at once add up and can fold the map even when each key alone is safe. The whole set is scaled down
 * until the weighted map keeps its Jacobian above the floor; a single key that is safe alone is not touched.
 */
export function tameHandles(grid: WeightGrid, handles: readonly Handle[]): Handle[] {
  let gain = 1;
  let current: readonly Handle[] = handles;
  for (let round = 0; round < GAIN_ROUNDS; round += 1) {
    const worst = minJacobianOf(grid, current);
    if (worst >= GAIN_FLOOR) break;
    gain *= Math.max(0.35, Math.min(0.9, (1 - GAIN_FLOOR) / (1 - worst)));
    current = handles.map((h) => scaleHandle(h, gain));
  }
  return [...current];
}

/** Local damping: cells where the weighted map folds lose weight until the Jacobian stays above the floor. */
function limitFolds(grid: WeightGrid, handles: readonly Handle[]): void {
  const { nx, ny } = grid;
  for (let round = 0; round < DAMP_ROUNDS; round += 1) {
    const [dx, dy] = displacementField(grid, handles);
    const next = grid.w.slice();
    let folded = false;
    for (let j = 1; j < ny - 1; j += 1) for (let i = 1; i < nx - 1; i += 1) {
      const k = j * nx + i;
      if (jacobianAt(grid, dx, dy, k) >= MIN_JACOBIAN) continue;
      folded = true;
      for (const o of [0, -1, 1, -nx, nx, -nx - 1, -nx + 1, nx - 1, nx + 1]) next[k + o] = Math.min(next[k + o], grid.w[k + o] * 0.6);
    }
    if (!folded) return;
    grid.w = filter2d(next, nx, ny, 1, 1, "mean");
  }
}

function insidePolygon(poly: readonly { x: number; y: number }[], x: number, y: number): boolean {
  let inside = false;
  for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
    if ((poly[a].y > y) !== (poly[b].y > y) && x < (poly[b].x - poly[a].x) * (y - poly[a].y) / (poly[b].y - poly[a].y) + poly[a].x) inside = !inside;
  }
  return inside;
}

export interface FaceWeights { grid: WeightGrid; handles: Handle[] }

const EDGE_FADE = 0.08;
/** Narrow enough that background beside the hair stays straight. */
const HEAD_FEATHER = 0.015;
/** Face size shrinks harder at the hair edge; a narrower feather there fires the fold guard and weakens the whole edit. */
export const FACE_SIZE_FEATHER = 0.03;

/** A wide resize must not read past the photo, which would smear its edge pixels. */
function fadeAtImageEdges(grid: WeightGrid): void {
  for (let j = 0; j < grid.ny; j += 1) for (let i = 0; i < grid.nx; i += 1) {
    const x = grid.left + (i + 0.5) * grid.cw, y = grid.top + (j + 0.5) * grid.ch;
    grid.w[j * grid.nx + i] *= smooth(Math.min(x, y, 1 - x, 1 - y) / EDGE_FADE);
  }
}

/**
 * Compact, soft person support shared by the mesh and head resize. The feather depends on
 * head size, never slider travel: dilation by the travel distance bends nearby background.
 * Sum person classes so the hair/skin boundary does not introduce a seam.
 */
export function buildPersonWeights(mask: SegmentationMasks, box: readonly number[], feather = HEAD_FEATHER): WeightGrid {
  const [left, right, top, bottom] = box;
  const nx = GRID, ny = Math.max(8, Math.round(nx * (bottom - top) / (right - left)));
  const grid: WeightGrid = { left, top, cw: (right - left) / nx, ch: (bottom - top) / ny, nx, ny, w: new Float32Array(nx * ny) };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = left + (i + 0.5) * grid.cw, y = top + (j + 0.5) * grid.ch;
    const person = [1, 2, 3, 4].reduce((sum, kind) => sum + probability(mask, kind, x, y), 0);
    grid.w[j * nx + i] = smooth((person - 0.05) / 0.9);
  }
  const rx = Math.max(1, Math.round(nx * feather)), ry = Math.max(1, Math.round(ny * feather));
  grid.w = filter2d(filter2d(grid.w, nx, ny, rx, ry, "mean"), nx, ny, rx, ry, "mean");
  fadeAtImageEdges(grid);
  return grid;
}

/**
 * Person support for the keys that are not handles (contour rule, feature blobs, rigid forehead and chin): background
 * beyond `reach` of the person gets no move, and a visible hand over the face drops it. The support is dilated by
 * `reach` so a silhouette move such as face width still reaches the background beside the head, then feathered.
 */
export function buildMotionWeights(
  mask: SegmentationMasks,
  reach: { x: number; y: number },
  oval: readonly { x: number; y: number }[],
  hands: readonly { x: number; y: number }[],
  handReach: { x: number; y: number },
): WeightGrid {
  const nx = GRID, ny = GRID;
  const grid: WeightGrid = { left: 0, top: 0, cw: 1 / nx, ch: 1 / ny, nx, ny, w: new Float32Array(nx * ny) };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * grid.cw, y = (j + 0.5) * grid.ch;
    const person = [1, 2, 3, 4].reduce((sum, kind) => sum + probability(mask, kind, x, y), 0);
    grid.w[j * nx + i] = smooth((person - 0.05) / 0.9);
  }
  const rx = Math.max(1, Math.round(nx * HEAD_FEATHER)), ry = Math.max(1, Math.round(ny * HEAD_FEATHER));
  const dx = Math.max(rx, Math.ceil(reach.x / grid.cw)), dy = Math.max(ry, Math.ceil(reach.y / grid.ch));
  grid.w = filter2d(filter2d(grid.w, nx, ny, rx, ry, "mean"), nx, ny, dx, dy, "max");
  grid.w = filter2d(grid.w, nx, ny, dx, dy, "mean");
  // Hand over the face, as the handle path's occlusion: applied after the dilation so it is not bled back in. Only inside the
  // face outline or near a visible wrist/finger joint (`hands`), so the bodySkin neck below the chin is not taken for a hand;
  // feathered like the person support.
  const hand = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * grid.cw, y = (j + 0.5) * grid.ch;
    const near = insidePolygon(oval, x, y) ? 1 : Math.max(0, ...hands.map((h) => 1 - smooth((Math.hypot((x - h.x) / handReach.x, (y - h.y) / handReach.y) - 1) / 0.5)));
    if (near > 0) hand[j * nx + i] = near * smooth((probability(mask, 2, x, y) - probability(mask, 3, x, y) - 0.1) / 0.4);
  }
  const blurred = filter2d(filter2d(hand, nx, ny, rx, ry, "mean"), nx, ny, rx, ry, "mean");
  for (let k = 0; k < grid.w.length; k++) grid.w[k] *= 1 - blurred[k];
  return grid;
}

/** Mask weights eroded and blurred by SOFTEN handle radii; the handles are scaled and the weights damped where the composed map would fold. */
export function buildWeights(mask: SegmentationMasks, handles: readonly Handle[], box: number[]): FaceWeights {
  if (handles[0].maskKind === "head" && handles[0].group === "headZoom") {
    const grid = buildPersonWeights(mask, box);
    const tamed = tameHandles(grid, handles);
    limitFolds(grid, tamed);
    return { grid, handles: tamed };
  }
  const [left, right, top, bottom] = box;
  const nx = handles.some(handle => handle.skinMask) ? GRID * 2 : GRID;
  const ny = Math.max(8, Math.round(nx * (bottom - top) / (right - left)));
  const grid: WeightGrid = { left, top, cw: (right - left) / nx, ch: (bottom - top) / ny, nx, ny, w: new Float32Array(nx * ny) };
  for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
    const x = left + (i + 0.5) * grid.cw, y = top + (j + 0.5) * grid.ch;
    if (handles[0].maskKind === "skin") {
      const skin = Math.max(probability(mask, 2, x, y), probability(mask, 3, x, y));
      const other = Math.max(probability(mask, 0, x, y), probability(mask, 1, x, y), probability(mask, 4, x, y), probability(mask, 5, x, y));
      grid.w[j * nx + i] = smooth((skin - other - 0.05) / 0.5);
    } else grid.w[j * nx + i] = faceMaskWeight(mask, x, y);
  }
  const meanRx = handles.reduce((sum, h) => sum + h.rx, 0) / handles.length;
  const meanRy = handles.reduce((sum, h) => sum + h.ry, 0) / handles.length;
  if (handles[0].maskKind) {
    const dx = Math.max(...handles.map((h) => Math.abs(h.dx) + Math.abs(h.scale) * h.rx));
    const dy = Math.max(...handles.map((h) => Math.abs(h.dy) + Math.abs(h.scale) * h.ry));
    grid.w = filter2d(grid.w, nx, ny, Math.max(1, Math.ceil(dx * 1.2 / grid.cw)), Math.max(1, Math.ceil(dy * 1.2 / grid.ch)), "max");
    grid.w = filter2d(grid.w, nx, ny, Math.max(1, Math.ceil(Math.max(meanRx * 0.03, dx * 1.8) / grid.cw)), Math.max(1, Math.ceil(Math.max(meanRy * 0.03, dy * 1.8) / grid.ch)), "mean");
    fadeAtImageEdges(grid);
    const tamed = tameHandles(grid, handles); limitFolds(grid, tamed);
    return { grid, handles: tamed };
  }
  const rx = Math.max(1, Math.round(meanRx * SOFTEN / grid.cw));
  const ry = Math.max(1, Math.round(meanRy * SOFTEN / grid.ch));
  grid.w = filter2d(filter2d(grid.w, nx, ny, rx, ry, "min"), nx, ny, rx, ry, "mean");
  grid.w = filter2d(grid.w, nx, ny, rx, ry, "mean");
  const tamed = tameHandles(grid, handles);
  limitFolds(grid, tamed);
  return { grid, handles: tamed };
}

export function sampleWeight(grid: WeightGrid, x: number, y: number): number {
  const fx = Math.max(0, Math.min(grid.nx - 1, (x - grid.left) / grid.cw - 0.5));
  const fy = Math.max(0, Math.min(grid.ny - 1, (y - grid.top) / grid.ch - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(grid.nx - 1, x0 + 1);
  const y1 = Math.min(grid.ny - 1, y0 + 1);
  const row = (yy: number) => grid.w[yy * grid.nx + x0] * (1 - (fx - x0)) + grid.w[yy * grid.nx + x1] * (fx - x0);
  return row(y0) * (1 - (fy - y0)) + row(y1) * (fy - y0);
}
