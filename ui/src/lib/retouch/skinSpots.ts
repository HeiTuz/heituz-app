import { LUMA } from "./colorMath";
import { blurPlane, newPlane, type Plane } from "./skinGeometry";
import { smoothstep } from "./skinMath";

export interface RgbaImage {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

export type SpotKind = "acne" | "freckle" | "mole";

/** A blemish in pixels of the working grid, with its detector response (higher is stronger) and its class. */
export interface SpotCandidate {
  x: number;
  y: number;
  r: number;
  score: number;
  kind: SpotKind;
}

/** Blob radii as fractions of the face width (plan: 0.3 to 1.5 percent). */
const RADII = [0.004, 0.008, 0.014, 0.022];
const MAX_SPOTS = 120;
/** Red dots lose green but hardly any red; brown dots lose both. Below this red-to-green loss ratio a dot is acne. */
const ACNE_RATIO = 0.45;
/** A dot at least this wide (face width fraction) and this much darker than its ring is a mole. */
const MOLE_RADIUS = 0.0105;
const MOLE_DARKNESS = 0.1;

function greenPlane(image: RgbaImage): Plane {
  const plane = newPlane(image.width, image.height);
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] = image.data[i * 4 + 1] / 255;
  return plane;
}

function ringMin(skin: Plane, x: number, y: number, radius: number): number {
  let low = 1;
  for (let k = 0; k < 8; k += 1) {
    const px = Math.round(x + Math.cos((k * Math.PI) / 4) * radius);
    const py = Math.round(y + Math.sin((k * Math.PI) / 4) * radius);
    low = Math.min(low, px < 0 || py < 0 || px >= skin.width || py >= skin.height ? 0 : skin.data[py * skin.width + px]);
  }
  return low;
}

/** Spread of the green channel on a ring around the dot: a real blemish sits on flat skin, an edge or a gap does not. */
function ringSpread(image: Plane, x: number, y: number, radius: number): number {
  let low = 1;
  let high = 0;
  for (let k = 0; k < 12; k += 1) {
    const px = Math.min(image.width - 1, Math.max(0, Math.round(x + Math.cos((k * Math.PI) / 6) * radius)));
    const py = Math.min(image.height - 1, Math.max(0, Math.round(y + Math.sin((k * Math.PI) / 6) * radius)));
    const v = image.data[py * image.width + px];
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  return high - low;
}

function scan(image: Plane, skin: Plane, radius: number, floor: number): SpotCandidate[] {
  const inner = { ...image, data: image.data.slice() };
  const outer = { ...image, data: image.data.slice() };
  blurPlane(inner, radius * 0.6);
  blurPlane(outer, radius * 2.2);
  const { width, height } = image;
  const out: SpotCandidate[] = [];
  const step = Math.max(1, Math.floor(radius / 2));
  const win = Math.max(1, Math.round(radius * 1.5));
  for (let y = win; y < height - win; y += step) for (let x = win; x < width - win; x += step) {
    const i = y * width + x;
    const response = outer.data[i] - inner.data[i];
    if (response < floor || skin.data[i] < 0.8 || ringMin(skin, x, y, radius * 2.5) < 0.5) continue;
    let peak = true;
    for (let dy = -win; dy <= win && peak; dy += step) for (let dx = -win; dx <= win; dx += step) {
      if (outer.data[i + dy * width + dx] - inner.data[i + dy * width + dx] > response) { peak = false; break; }
    }
    if (peak && ringSpread(image, x, y, radius * 2.2) <= Math.max(0.06, response * 1.5)) out.push({ x, y, r: radius, score: response, kind: "freckle" });
  }
  return out;
}

function centreColour(image: RgbaImage, x: number, y: number): [number, number, number] {
  const sum = [0, 0, 0];
  for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
    const px = Math.min(image.width - 1, Math.max(0, x + dx));
    const py = Math.min(image.height - 1, Math.max(0, y + dy));
    for (let c = 0; c < 3; c += 1) sum[c] += image.data[(py * image.width + px) * 4 + c] / 255 / 9;
  }
  return sum as [number, number, number];
}

/** Sorts a dot by colour and size: red is acne, big dark brown is a mole, the rest is a freckle. */
export function classifySpot(image: RgbaImage, spot: SpotCandidate, faceWidthPx: number): SpotKind {
  const ring = ringFill(image, spot.x, spot.y, spot.r);
  const centre = centreColour(image, spot.x, spot.y);
  const lossR = ring[0] - centre[0];
  const lossG = ring[1] - centre[1];
  if (lossG > 0.01 && lossR / lossG < ACNE_RATIO) return "acne";
  const darkness = ring[1] - centre[1];
  return spot.r >= MOLE_RADIUS * faceWidthPx && darkness >= MOLE_DARKNESS ? "mole" : "freckle";
}

/**
 * Finds small dark or red dots on skin: the difference of two blurs of the green channel (where blemishes
 * absorb most light) at three radii, kept only well inside the skin mask and where no neighbour is stronger.
 */
export function detectBlemishes(image: RgbaImage, skin: Plane, faceWidthPx: number, floor = 0.012): SpotCandidate[] {
  if (faceWidthPx <= 0) return [];
  const green = greenPlane(image);
  const found = RADII.flatMap((fraction) => scan(green, skin, Math.max(1.2, fraction * faceWidthPx), floor));
  found.sort((a, b) => b.score - a.score);
  const kept: SpotCandidate[] = [];
  for (const spot of found) {
    if (kept.length >= MAX_SPOTS) break;
    if (kept.every((other) => Math.hypot(other.x - spot.x, other.y - spot.y) > (other.r + spot.r) * 1.5)) {
      kept.push({ ...spot, kind: classifySpot(image, spot, faceWidthPx) });
    }
  }
  return kept;
}

/** Fill colour from a ring of neighbours; the middle half by brightness, so other dots do not leak in. */
export function ringFill(image: RgbaImage, x: number, y: number, radius: number): [number, number, number] {
  const samples: { luma: number; rgb: [number, number, number] }[] = [];
  for (let k = 0; k < 16; k += 1) {
    const a = (k * Math.PI) / 8;
    const px = Math.min(image.width - 1, Math.max(0, Math.round(x + Math.cos(a) * radius * 1.7)));
    const py = Math.min(image.height - 1, Math.max(0, Math.round(y + Math.sin(a) * radius * 1.7)));
    const i = (py * image.width + px) * 4;
    const rgb: [number, number, number] = [image.data[i] / 255, image.data[i + 1] / 255, image.data[i + 2] / 255];
    samples.push({ luma: rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2], rgb });
  }
  samples.sort((a, b) => a.luma - b.luma);
  const middle = samples.slice(4, 12);
  return [0, 1, 2].map((c) => middle.reduce((s, m) => s + m.rgb[c], 0) / middle.length) as [number, number, number];
}

export interface FixSpot {
  x: number;
  y: number;
  r: number;
  weight: number;
}

/** Writes soft discs of ring colour into an RGBA buffer (alpha = how much to replace). Larger weight wins on overlap. */
export function rasterFix(image: RgbaImage, spots: readonly FixSpot[]): Uint8Array {
  const { width, height } = image;
  const out = new Uint8Array(width * height * 4);
  for (const spot of spots) {
    const fill = ringFill(image, spot.x, spot.y, spot.r);
    const reach = spot.r * 1.5;
    for (let y = Math.max(0, Math.floor(spot.y - reach)); y <= Math.min(height - 1, Math.ceil(spot.y + reach)); y += 1) {
      for (let x = Math.max(0, Math.floor(spot.x - reach)); x <= Math.min(width - 1, Math.ceil(spot.x + reach)); x += 1) {
        const d = Math.hypot(x + 0.5 - spot.x, y + 0.5 - spot.y);
        const weight = (1 - smoothstep(spot.r * 0.7, reach, d)) * spot.weight;
        const i = (y * width + x) * 4;
        if (weight * 255 <= out[i + 3]) continue;
        out[i] = Math.round(fill[0] * 255);
        out[i + 1] = Math.round(fill[1] * 255);
        out[i + 2] = Math.round(fill[2] * 255);
        out[i + 3] = Math.round(weight * 255);
      }
    }
  }
  return out;
}

/** Freckles are faint: they are accepted down to a lower response than acne or moles. */
const FRECKLE_THRESHOLD = { max: 0.07, span: 0.06 };

/** Auto blemishes for a slider 0..100: a stronger slider also accepts weaker dots. */
export function autoFixSpots(candidates: readonly SpotCandidate[], amount: number, kind?: SpotKind): FixSpot[] {
  if (amount <= 0) return [];
  const threshold = kind === "freckle" ? FRECKLE_THRESHOLD.max - FRECKLE_THRESHOLD.span * (amount / 100) : 0.1 - 0.075 * (amount / 100);
  return candidates.filter((c) => c.score >= threshold && (kind === undefined || c.kind === kind))
    .map((c) => ({ x: c.x, y: c.y, r: c.r, weight: smoothstep(threshold, threshold * 1.6, c.score) }))
    .filter((spot) => spot.weight > 0);
}
