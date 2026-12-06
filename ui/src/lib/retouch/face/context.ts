import type { DetectionResult, Landmark, SegmentationMasks } from "../detectTypes";
import { mediapipeBodyJoints } from "../bodyJoints";
import type { Handle } from "./handle";
import { occlusion } from "./mask";
import { topologyOf, type FaceTopology } from "./topology";

/** A landmark index or a normalized image point. */
export type At = number | { x: number; y: number };

/** Slider values of one key as fractions of the maximum (-1..1), per side of the person. */
export interface KeyInput { left: number; right: number }

/** One side of the person; x grows to the photo's right, which is the person's left. */
export interface Side {
  /** Direction away from the face centre on the photo: -1 for the person's right, +1 for the person's left. */
  sx: 1 | -1;
  v: number;
  /** Picks a landmark by side: the first index belongs to the person's right (photo left). */
  i(right: number, left: number): number;
}

export interface FaceCtx {
  pts: readonly Landmark[];
  topo: FaceTopology;
  pose: readonly Landmark[] | null;
  segmentation: SegmentationMasks | null;
  wrists: readonly Landmark[];
  /** Image size in pixels; every length below is in face widths (fw) so handles stay round in the photo. */
  W: number;
  H: number;
  /** Face width in pixels: landmark 234 to 454. */
  fw: number;
  /** Normalized x of the midpoint between landmarks 234 and 454. */
  cx: number;
  at(a: At): { x: number; y: number };
  mid(...a: At[]): { x: number; y: number };
  /** Offset from a to b in face widths (u right, v down). */
  delta(a: At, b: At): { u: number; v: number };
  /** Translation: content at the point moves by (u, v) face widths inside radius R. */
  move(at: At, u: number, v: number, R: number): Handle;
  /** Isotropic scale: positive enlarges. */
  grow(at: At, s: number, R: number): Handle;
  /** Scale along the axis at angle (0 = horizontal, pi/2 = vertical) and across it. */
  stretch(at: At, angle: number, along: number, across: number, R: number): Handle;
  /** Rotation in radians, positive clockwise on the photo. */
  spin(at: At, phi: number, R: number): Handle;
  sides(input: KeyInput, make: (side: Side) => Handle[]): Handle[];
}

const MAX_TRAVEL = 0.45;
const MAX_SCALE = 0.35;
const MIN_FACE_WIDTH = 0.025;
const clampScale = (s: number) => Math.max(-MAX_SCALE, Math.min(MAX_SCALE, s));

export function createFaceCtx(points: readonly Landmark[], detection: DetectionResult, topo: FaceTopology = topologyOf(detection)): FaceCtx | null {
  const left = points[topo.widthEnds[0]];
  const right = points[topo.widthEnds[1]];
  if (!left || !right || points.length < topo.minPoints) return null;
  const W = detection.original.width;
  const H = detection.original.height;
  if (Math.abs(right.x - left.x) < MIN_FACE_WIDTH) return null;
  const fw = Math.hypot((right.x - left.x) * W, (right.y - left.y) * H);
  const mask = detection.segmentation;
  const wrists = (detection.poses ?? []).flatMap((pose) => {
    const joints = mediapipeBodyJoints(pose);
    return [joints("leftWrist"), joints("rightWrist")];
  }).filter((p): p is Landmark => Boolean(p));
  const at = (a: At) => (typeof a === "number" ? points[a] : a);
  const base = (a: At, R: number): Handle => {
    const p = at(a);
    const confidence = mask ? occlusion(mask, { x: p.x, y: p.y, z: 0 }, wrists) : 1;
    return { x: p.x, y: p.y, rx: R * fw / W, ry: R * fw / H, dx: 0, dy: 0, scale: 0, confidence };
  };
  return {
    pts: points, topo, pose: matchingPose(points, detection, topo), segmentation: mask, wrists, W, H, fw, cx: (left.x + right.x) / 2,
    at: (a) => ({ x: at(a).x, y: at(a).y }),
    mid: (...a) => ({ x: a.reduce<number>((s, p) => s + at(p).x, 0) / a.length, y: a.reduce<number>((s, p) => s + at(p).y, 0) / a.length }),
    delta: (a, b) => ({ u: (at(b).x - at(a).x) * W / fw, v: (at(b).y - at(a).y) * H / fw }),
    move(a, u, v, R) {
      const limit = MAX_TRAVEL * R / Math.max(MAX_TRAVEL * R, Math.hypot(u, v));
      return { ...base(a, R), dx: u * limit * fw / W, dy: v * limit * fw / H };
    },
    grow: (a, s, R) => ({ ...base(a, R), scale: clampScale(s) }),
    stretch: (a, angle, along, across, R) => ({ ...base(a, R), m: stretchMatrix(angle, along, across, W, H) }),
    spin: (a, phi, R) => ({ ...base(a, R), m: [0, -phi * H / W, phi * W / H, 0] }),
    sides: sidesOf,
  };
}

export function matchingPose(points: readonly Landmark[], detection: DetectionResult, topo: FaceTopology = topologyOf(detection)): readonly Landmark[] | null {
  const nose = points[topo.noseTip], a = points[topo.widthEnds[0]], b = points[topo.widthEnds[1]];
  if (!nose || !a || !b) return null;
  const { width, height } = detection.original;
  const distance = (p: Landmark, q: Landmark) => Math.hypot((p.x - q.x) * width, (p.y - q.y) * height);
  const candidates = (detection.poses ?? []).filter((pose) => {
    const joints = mediapipeBodyJoints(pose);
    return (joints("nose")?.visibility ?? 0) > 0.5
      && (joints("leftShoulder")?.visibility ?? 0) > 0.5
      && (joints("rightShoulder")?.visibility ?? 0) > 0.5;
  });
  const noseOf = (pose: readonly Landmark[]) => mediapipeBodyJoints(pose)("nose")!;
  const pose = [...candidates].sort((p, q) => distance(noseOf(p), nose) - distance(noseOf(q), nose))[0];
  if (!pose || distance(noseOf(pose), nose) > distance(a, b) * 0.6) return null;
  const nearest = (detection.faces ?? []).filter((face) => face[topo.noseTip])
    .every((face) => distance(face[topo.noseTip], noseOf(pose)) >= distance(nose, noseOf(pose)) - 1e-6);
  return nearest ? pose : null;
}

function stretchMatrix(angle: number, along: number, across: number, W: number, H: number): [number, number, number, number] {
  const [p, q] = [clampScale(along), clampScale(across)];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const xy = (p - q) * c * s;
  return [p * c * c + q * s * s, xy * H / W, xy * W / H, p * s * s + q * c * c];
}

function sidesOf(input: KeyInput, make: (side: Side) => Handle[]): Handle[] {
  const out: Handle[] = [];
  if (input.right !== 0) out.push(...make({ sx: -1, v: input.right, i: (r) => r }));
  if (input.left !== 0) out.push(...make({ sx: 1, v: input.left, i: (_r, l) => l }));
  return out;
}
