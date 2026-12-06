import type { DetectionResult, Landmark } from "../detectTypes";
import { faceValue, RIGID_FEATURE_KEYS, type FaceAdjustment, type FaceKey } from "../faceKeys";
import { probability, smooth } from "./mask";
import { yawScale } from "./referenceContour";
import { topologyOf, type FaceTopology } from "./topology";
import { sampleWeight, type WeightGrid } from "./weights";

type Point = { readonly x: number; readonly y: number };
type Polygon = readonly Point[];

const GRID = 128;
const BROW_FALLOFF = 0.11;
const LIP_FALLOFF = 0.13;
const NOSE_FALLOFF = 0.1;
const CHIN_FALLOFF = 0.24;
const STILL_FALLOFF = 0.05;
const BRIDGE_FALLOFF = 0.1;
const CORNER_FALLOFF = 0.09;
/** Outer eye corner, both ends: a narrower spread keeps the - end near the reference (a wider one moved the corner 6px against 3px). */
const OUTER_CORNER_FALLOFF = 0.065;
/** Eye corner spreads are at least this many warp-map cells: on a small face (full-body photo, ~22 cells per face width) 0.065-0.09 fw is under two cells and the corner moved at half strength in steps. */
const MIN_CORNER_CELLS = 3;

/** [-100 end, +100 end] multipliers that bring moves to ~reference strength. Only ends measured >1.25x the reference are listed. Measured 2026-11-13, one person. */
const END_GAIN: Partial<Record<FaceKey, readonly [number, number]>> = {
  philtrum: [0.57, 0.65], middleSection: [0.75, 0.62], lowerSection: [0.74, 0.57],
  noseShift: [0.43, 0.37], noseLength: [1, 0.65], noseTip: [1, 0.61], noseSize: [0.76, 1],
  mouthSize: [0.78, 0.33], mouthWidth: [1, 0.71], mouthVertical: [0.67, 0.33], mouthShift: [0.59, 0.59],
  browTilt: [0.69, 1], eyeOuter: [0.4, 0.85], // + end 0.85 (round 4): harness juri +100 IoU 0.478->0.508, error median 0.53->0.42px, min J 0.553->0.614. A wider + spread (0.09) gave J 0.675 but IoU 0.321, error 0.70px, aiba background 2.2->6.1px. - end: the reach was mostly spread, so gain 0.75 gave 2.44x the reference (2026-11-19)
  // + deepens the M: the lip rises into the philtrum, which the nose still-zone then squeezes. At gain 1 the 3 reference photos fold to min J 0.259-0.295 (guard eased to 0.65-0.8), 0.85 still reached 0.26; 0.6 keeps min J >= 0.64 and ~1.5x the reference's M-depth move (2026-11-25)
  lipMShape: [1, 0.6],
};

/** Face widths above the estimated hairline over which forehead moves return to zero: crown and outer hair stay. */
const FOREHEAD_FADE = 0.2;

/** `apply` maps a point of the feature to where it lands, in aspect-corrected coordinates. */
interface Piece {
  region: Polygon;
  falloff: number;
  still: readonly Polygon[];
  /** Forehead and chin moves follow the person mask: they must not drag the background, hair-free neck or a hand. */
  masked?: true;
  apply(point: Point): Point;
}

interface FaceFrame { aspect: number; fw: number; right: Point; down: Point; pick(indices: readonly number[]): Point[]; at(index: number): Point }

function frameOf(points: readonly Landmark[], topo: FaceTopology, aspect: number): FaceFrame {
  const at = (index: number) => ({ x: points[index].x * aspect, y: points[index].y });
  const [a, b] = topo.widthEnds.map(at);
  const top = at(topo.foreheadTop), chin = at(topo.chin);
  const length = Math.hypot(chin.x - top.x, chin.y - top.y) || 1;
  const down = { x: (chin.x - top.x) / length, y: (chin.y - top.y) / length };
  return { aspect, fw: Math.hypot(b.x - a.x, b.y - a.y), down, right: { x: down.y, y: -down.x }, at, pick: (indices) => indices.map(at) };
}

const shift = (by: Point) => (p: Point) => ({ x: p.x + by.x, y: p.y + by.y });
const along = (axis: Point, amount: number) => ({ x: axis.x * amount, y: axis.y * amount });
const centroid = (polygon: Polygon) => ({ x: polygon.reduce((s, p) => s + p.x, 0) / polygon.length, y: polygon.reduce((s, p) => s + p.y, 0) / polygon.length });

function turn(centre: Point, radians: number) {
  const c = Math.cos(radians), s = Math.sin(radians);
  return (p: Point) => ({ x: centre.x + (p.x - centre.x) * c - (p.y - centre.y) * s, y: centre.y + (p.x - centre.x) * s + (p.y - centre.y) * c });
}

function stretchAlong(origin: Point, axis: Point, factor: number) {
  return (p: Point) => {
    const u = (p.x - origin.x) * axis.x + (p.y - origin.y) * axis.y;
    return { x: p.x + axis.x * u * (factor - 1), y: p.y + axis.y * u * (factor - 1) };
  };
}

/** An extrapolated contour, not additional detected landmarks or a measured hairline. */
export function estimatedForeheadRing(points: readonly Landmark[], topo: FaceTopology, aspect: number) {
  const frame = frameOf(points, topo, aspect);
  const brow = centroid(frame.pick(topo.browUpperRow)), top = frame.at(topo.foreheadTop);
  const eyeCentres = topo.eyeRing.map((ring) => centroid(frame.pick(ring)));
  const eyeDistance = Math.hypot(eyeCentres[1].x - eyeCentres[0].x, eyeCentres[1].y - eyeCentres[0].y);
  const chin = frame.at(topo.chin);
  const browToChin = Math.hypot(chin.x - brow.x, chin.y - brow.y);
  const detectedHeight = (brow.x - top.x) * frame.down.x + (brow.y - top.y) * frame.down.y;
  const height = Math.max(detectedHeight + eyeDistance * 0.16 + browToChin * 0.04, eyeDistance * 0.65 + browToChin * 0.18);
  const lift = height - detectedHeight;
  const ring = frame.pick(topo.foreheadTopEdge).map((p) => {
    const lateral = Math.abs((p.x - top.x) * frame.right.x + (p.y - top.y) * frame.right.y);
    return shift(along(frame.down, -lift * (0.4 + 0.6 * smooth(1 - lateral / (frame.fw * 0.5)))))(p);
  });
  return { estimated: true as const, ring, brow, height };
}

/** Average a band, rather than gating individual pixels and tearing strands at a segmentation edge. */
function foreheadExposure(ring: Polygon, brow: Point, frame: FaceFrame, detection: DetectionResult, selected: number): number {
  const crop = detection.faceSegmentations?.find((entry) => entry.faceIndex === selected);
  const mask = crop?.masks ?? detection.segmentation;
  if (!mask) return 1;
  let hair = 0, samples = 0;
  for (const p of ring) for (const t of [0.25, 0.5, 0.75]) {
    const x = (p.x * (1 - t) + brow.x * t) / frame.aspect, y = p.y * (1 - t) + brow.y * t;
    const sx = crop ? (x - crop.crop.left) / crop.crop.width : x;
    const sy = crop ? (y - crop.crop.top) / crop.crop.height : y;
    if (sx < 0 || sx > 1 || sy < 0 || sy > 1) continue;
    hair += probability(mask, 1, sx, sy);
    samples += 1;
  }
  return 1 - 0.85 * smooth(hair / (samples || 1));
}

function foreheadPiece(key: FaceKey, face: FaceAdjustment, frame: FaceFrame, topo: FaceTopology, detection: DetectionResult): Piece {
  const points = detection.faces?.[face.selected] ?? [];
  const upper = estimatedForeheadRing(points, topo, frame.aspect);
  const lower = frame.pick(topo.browUpperRow).map(shift(along(frame.down, -0.035 * frame.fw)));
  const region = [...upper.ring, ...lower];
  const exposure = foreheadExposure(upper.ring, upper.brow, frame, detection, face.selected);
  const fixed = [...topo.eyeRing, ...topo.browRing].map(frame.pick);
  const H = detection.original.height;
  const yaw = yawScale(points, detection.original.width, H, topo);
  // a turned head puts the brow centroid off the glabella; the width key measures from the bridge instead
  const blend = Math.min(1, Math.abs(yaw.share) / 0.1), bridge = frame.at(topo.noseBridgeTop);
  const origin = { x: upper.brow.x + (bridge.x - upper.brow.x) * blend, y: upper.brow.y + (bridge.y - upper.brow.y) * blend };
  const edgeOf = (p: Point) => Math.abs((p.x - origin.x) * frame.right.x + (p.y - origin.y) * frame.right.y);
  // ring[0] (332) and ring[6] (103) are mirror landmarks; the last point (54) has no mirror in the ring.
  const edges = { left: edgeOf(upper.ring[6]), right: edgeOf(upper.ring[0]) };
  return { region, falloff: 0.22 * frame.fw, still: fixed, masked: true, apply: (p) => {
    const lateral = (p.x - origin.x) * frame.right.x + (p.y - origin.y) * frame.right.y;
    const amount = faceValue(face, key, lateral < 0 ? "right" : "left") / 100 * exposure * (key === "foreheadWidth" ? yaw.at({ x: p.x * H, y: p.y * H }) : 1);
    const depth = (upper.brow.x - p.x) * frame.down.x + (upper.brow.y - p.y) * frame.down.y;
    const top = key === "foreheadWidth" ? upper.height / 2 : upper.height; // width peaks at the temples
    const band = smooth(depth / top) * (1 - smooth((depth - top) / (FOREHEAD_FADE * frame.fw)));
    if (key === "foreheadWidth") {
      const side = Math.abs(lateral), edge = lateral > 0 ? edges.right : edges.left;
      const bump = smooth(side / edge) * (1 - smooth((side - edge) / (0.15 * frame.fw)));
      return shift(along(frame.right, Math.sign(lateral) * 0.025 * frame.fw * amount * band * bump))(p);
    }
    return shift(along(frame.down, -(key === "hairline" ? 0.035 : 0.05) * frame.fw * amount * band))(p);
  } };
}

function piecesFor(key: FaceKey, face: FaceAdjustment, frame: FaceFrame, topo: FaceTopology, detection: DetectionResult): Piece[] {
  const { fw, down, right } = frame;
  const value = (side: "left" | "right") => {
    const v = faceValue(face, key, side) / 100, gain = END_GAIN[key];
    return gain ? v * gain[v < 0 ? 0 : 1] : v;
  };
  const eyes = topo.eyeRing.map((ring) => frame.pick(ring));
  const brows = topo.browRing.map((ring) => frame.pick(ring));
  const nose = frame.pick(topo.noseRing), lips = frame.pick(topo.lipsOuter);
  const chin = frame.pick(topo.chinSides.flat().concat(topo.chin));
  const browPiece = (side: 0 | 1, apply: Piece["apply"]): Piece => ({ region: brows[side], falloff: BROW_FALLOFF * fw, still: eyes, apply });
  // browRing is [person's right, person's left]: the person's right is on the photo's left.
  const sides = [{ index: 0 as const, out: -1, value: value("right") }, { index: 1 as const, out: 1, value: value("left") }];
  if (key === "foreheadHeight" || key === "foreheadWidth" || key === "hairline") return [foreheadPiece(key, face, frame, topo, detection)];
  if (key === "browPosition") return sides.map((s) => browPiece(s.index, shift(along(down, -0.022 * fw * s.value))));
  if (key === "browDistance") return sides.map((s) => browPiece(s.index, shift(along(right, s.out * 0.03 * fw * s.value))));
  if (key === "eyeInner" || key === "eyeOuter") {
    const corners = key === "eyeInner" ? topo.eyeInner : topo.eyeOuter, way = key === "eyeInner" ? -1 : 1;
    return sides.map((s) => ({ region: [frame.at(corners[s.index])], falloff: (key === "eyeOuter" ? OUTER_CORNER_FALLOFF : CORNER_FALLOFF) * fw, still: brows, apply: shift(along(right, s.out * way * 0.02 * fw * s.value)) }));
  }
  if (key === "browTilt") return sides.map((s) => browPiece(s.index, turn(centroid(brows[s.index]), -s.out * 0.15 * s.value)));
  const amount = value("left");
  const fixed = [...eyes, ...brows];
  const nosePiece = (apply: Piece["apply"]): Piece => ({ region: nose, falloff: NOSE_FALLOFF * fw, still: [...fixed, lips], apply });
  const noseCentre = centroid(nose), noseTop = frame.at(topo.noseBridgeTop);
  const mouthPiece = (apply: Piece["apply"]): Piece => ({ region: lips, falloff: LIP_FALLOFF * fw, still: [...fixed, nose], apply });
  const mouthCentre = centroid(lips);
  if (key === "mouthVertical") return [mouthPiece(shift(along(down, -0.04 * fw * amount)))];
  if (key === "mouthShift") return [mouthPiece(shift(along(right, 0.04 * fw * amount)))];
  if (key === "mouthWidth") return [mouthPiece(stretchAlong(mouthCentre, right, 1 + 0.16 * amount))];
  if (key === "mouthTilt") return [mouthPiece(turn(mouthCentre, 0.12 * amount))];
  if (key === "mouthSize") return [mouthPiece((p) => stretchAlong(mouthCentre, right, 1 + 0.1 * amount)(stretchAlong(mouthCentre, down, 1 + 0.1 * amount)(p)))];
  const lipLine = centroid([frame.at(topo.upperLipInner), frame.at(topo.lowerLipInner)]);
  const depth = (p: Point) => (p.x - lipLine.x) * down.x + (p.y - lipLine.y) * down.y;
  if (key === "upperLip") return [mouthPiece((p) => depth(p) < 0 ? stretchAlong(lipLine, down, 1 + 0.2 * amount)(p) : p)];
  if (key === "lowerLip") return [mouthPiece((p) => depth(p) > 0 ? stretchAlong(lipLine, down, 1 + (amount > 0 ? 0.14 : 0.24) * amount)(p) : p)];
  if (key === "lipMShape") {
    const peaks = topo.upperLipPeaks.map(frame.at);
    return [mouthPiece((p) => {
      if (depth(p) >= 0) return p;
      const near = Math.max(...peaks.map((peak) => smooth(1 - Math.abs((p.x - peak.x) * right.x + (p.y - peak.y) * right.y) / (0.09 * fw))));
      // depth is negative above the lip line: + moves the peaks up (deeper M), as faceKeys.ts says; it used to move them down
      return shift(along(down, 0.35 * depth(p) * amount * near))(p);
    })];
  }
  const chinPoint = frame.at(topo.chin);
  if (key === "chinShape") return [{ region: chin, falloff: CHIN_FALLOFF * fw, still: [...fixed, nose, lips], masked: true, apply: stretchAlong(chinPoint, right, 1 + 0.22 * amount) }];
  if (key === "chinTaper") {
    const start = centroid(chin);
    return [{ region: chin, falloff: CHIN_FALLOFF * fw, still: [...fixed, nose, lips], masked: true, apply: (p) => {
      const t = Math.max(0, Math.min(1, ((p.x - start.x) * down.x + (p.y - start.y) * down.y) / (0.12 * fw) + 0.5));
      return stretchAlong(chinPoint, right, 1 - (amount > 0 ? 0.42 : 0.2) * amount * t)(p);
    } }];
  }
  if (key === "noseBridge") {
    const centre = frame.at(topo.noseBridge), reach = 0.045 * fw;
    return [{ region: frame.pick([topo.noseBridgeTop, topo.noseBridge, topo.noseBridgeLow]), falloff: BRIDGE_FALLOFF * fw, still: [...fixed, lips], apply: (p) => {
      const lateral = (p.x - centre.x) * right.x + (p.y - centre.y) * right.y;
      return shift(along(right, 0.65 * amount * reach * Math.tanh(lateral / reach)))(p);
    } }];
  }
  if (key === "noseTip") {
    // Wing pixels stay put and the tip mass gathers toward point 4 (round 4 harness IoU at +-100: 0.22/0.16 -> 0.32/0.31).
    const tip = frame.at(topo.noseTipTop);
    return [{ region: frame.pick([topo.noseTipTop, topo.noseTip, topo.noseBase]), falloff: NOSE_FALLOFF * fw, still: [...fixed, lips, ...topo.noseWing.map((i) => [frame.at(i)])], apply: (p) => stretchAlong(tip, right, 1 + 0.15 * amount)(stretchAlong(tip, down, 1 + 0.15 * amount)(p)) }];
  }
  if (key === "facePitch") return [nosePiece(shift(along(down, 0.036 * fw * amount))), mouthPiece(shift(along(down, 0.034 * fw * amount)))].map((piece) => ({ ...piece, still: fixed }));
  if (key === "noseShift") return [nosePiece(shift(along(right, 0.04 * fw * amount)))];
  if (key === "noseWidth") return [nosePiece(stretchAlong(noseCentre, right, 1 + 0.1 * amount))];
  if (key === "noseLength") return [nosePiece(stretchAlong(noseTop, down, 1 - 0.1 * amount))];
  if (key === "noseSize") return [nosePiece((p) => stretchAlong(noseCentre, right, 1 + 0.12 * amount)(stretchAlong(noseCentre, down, 1 + 0.12 * amount)(p)))];
  if (key === "philtrum") return [{ region: lips, falloff: LIP_FALLOFF * fw, still: [...fixed, nose], apply: shift(along(down, 0.05 * fw * amount)) }];
  if (key === "middleSection") {
    return [
      { region: lips, falloff: LIP_FALLOFF * fw, still: fixed, apply: shift(along(down, 0.05 * fw * amount)) },
      { region: nose, falloff: NOSE_FALLOFF * fw, still: [...fixed, lips], apply: stretchAlong(noseTop, down, 1 + 0.12 * amount) },
    ];
  }
  if (key === "lowerSection") {
    return [
      { region: lips, falloff: LIP_FALLOFF * fw, still: [...fixed, nose], apply: shift(along(down, 0.035 * fw * amount)) },
      { region: chin, falloff: CHIN_FALLOFF * fw, still: [...fixed, nose, lips], masked: true, apply: shift(along(down, 0.07 * fw * amount)) },
    ];
  }
  return [];
}

function inside(point: Point, polygon: Polygon): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

function distanceTo(point: Point, polygon: Polygon): number {
  if (inside(point, polygon)) return 0;
  let best = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[j], ex = polygon[i].x - a.x, ey = polygon[i].y - a.y;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * ex + (point.y - a.y) * ey) / (ex * ex + ey * ey || 1)));
    best = Math.min(best, Math.hypot(point.x - a.x - ex * t, point.y - a.y - ey * t));
  }
  return best;
}

function weightGrids(piece: Piece, aspect: number, fw: number, minFalloff = 0): { region: WeightGrid; keep: WeightGrid } {
  const falloff = Math.max(piece.falloff, minFalloff);
  const xs = piece.region.map((p) => p.x), ys = piece.region.map((p) => p.y), reach = falloff * 1.05;
  const left = (Math.min(...xs) - reach) / aspect, right = (Math.max(...xs) + reach) / aspect, top = Math.min(...ys) - reach, bottom = Math.max(...ys) + reach;
  const nx = GRID, ny = Math.max(8, Math.round(GRID * (bottom - top) / ((right - left) * aspect)));
  const blank = (): WeightGrid => ({ left, top, cw: (right - left) / nx, ch: (bottom - top) / ny, nx, ny, w: new Float32Array(nx * ny) });
  const grid = blank(), keep = blank();
  for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
    const point = { x: (left + (i + 0.5) * grid.cw) * aspect, y: top + (j + 0.5) * grid.ch };
    let weight = 1;
    for (const polygon of piece.still) weight *= smooth(distanceTo(point, polygon) / (STILL_FALLOFF * fw));
    grid.w[j * nx + i] = smooth(1 - distanceTo(point, piece.region) / falloff);
    keep.w[j * nx + i] = weight;
  }
  return { region: grid, keep };
}

/** Writes the rigid feature moves into a normalized backward map. Each piece reads the inverse of its move. */
export function applyRigidFeatures(data: Float32Array, width: number, height: number, face: FaceAdjustment, detection: DetectionResult, person?: WeightGrid): void {
  const points = detection.faces?.[face.selected];
  if (!points) return;
  const topo = topologyOf(detection), aspect = detection.original.width / detection.original.height;
  const frame = frameOf(points, topo, aspect);
  const cornerFloor = MIN_CORNER_CELLS * Math.max(aspect / width, 1 / height);
  for (const key of RIGID_FEATURE_KEYS) {
    if (faceValue(face, key, "left") === 0 && faceValue(face, key, "right") === 0) continue;
    for (const piece of piecesFor(key, face, frame, topo, detection)) {
      const { region: grid, keep } = weightGrids(piece, aspect, frame.fw, key === "eyeInner" || key === "eyeOuter" ? cornerFloor : 0);
      for (let i = 0; i < width * height; i += 1) {
        const x = data[i * 2], y = data[i * 2 + 1];
        const point = { x: x * aspect, y }, moved = piece.apply(point);
        const dx = (moved.x - point.x) / aspect, dy = moved.y - point.y;
        // The feature's weight is read at its source, so its far edge keeps up; protected parts are tested where the pixel is now.
        const sx = x - dx, sy = y - dy;
        if (sx < grid.left || sy < grid.top || sx > grid.left + grid.nx * grid.cw || sy > grid.top + grid.ny * grid.ch) continue;
        const weight = sampleWeight(grid, sx, sy) * sampleWeight(keep, x, y) * (person && piece.masked ? sampleWeight(person, sx, sy) : 1);
        if (weight === 0) continue;
        data[i * 2] = Math.max(0, Math.min(1, x - dx * weight));
        data[i * 2 + 1] = Math.max(0, Math.min(1, y - dy * weight));
      }
    }
  }
}
