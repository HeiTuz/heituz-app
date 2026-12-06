import type { Vec6 } from "./facePoseLinear.ts";
import { stickerPoseMatrix } from "./skinStickerGeometry.ts";

const MIN_DEPTH = 1e-4;
const CAUCHY_DELTA = 0.05;

export interface Sample {
  readonly world: readonly [number, number, number];
  readonly image: readonly [number, number];
  readonly weight: number;
}

export interface Camera {
  readonly fx: number;
  readonly fy: number;
  readonly cx: number;
  readonly cy: number;
}

export interface Frame {
  readonly samples: readonly Sample[];
  readonly camera: Camera;
  readonly scale: number;
}

export interface Center {
  readonly world: readonly [number, number, number];
  readonly image: readonly [number, number];
}

export interface PixelSlope {
  readonly u: number;
  readonly v: number;
}

export interface ResidualStats {
  readonly rmsPixels: number;
  readonly maxErrorPixels: number;
}

export function centers(samples: readonly Sample[]): Center {
  let worldX = 0;
  let worldY = 0;
  let worldZ = 0;
  let imageU = 0;
  let imageV = 0;
  for (const sample of samples) {
    worldX += sample.world[0];
    worldY += sample.world[1];
    worldZ += sample.world[2];
    imageU += sample.image[0];
    imageV += sample.image[1];
  }
  const count = samples.length;
  return {
    world: [worldX / count, worldY / count, worldZ / count],
    image: [imageU / count, imageV / count],
  };
}

export function imageSpan(samples: readonly Sample[]): number {
  const center = centers(samples);
  let sum = 0;
  for (const sample of samples) {
    const du = sample.image[0] - center.image[0];
    const dv = sample.image[1] - center.image[1];
    sum += du * du + dv * dv;
  }
  return Math.sqrt(sum / samples.length);
}

export function rotateWorld(
  world: readonly [number, number, number],
  rotation: readonly [number, number, number],
): readonly [number, number, number] {
  const matrix = stickerPoseMatrix({ rotation, translation: [0, 0, 0] });
  return [
    matrix[0] * world[0] + matrix[4] * world[1] + matrix[8] * world[2],
    matrix[1] * world[0] + matrix[5] * world[1] + matrix[9] * world[2],
    matrix[2] * world[0] + matrix[6] * world[1] + matrix[10] * world[2],
  ];
}

export function projectSample(
  camera: Camera,
  pose: Vec6,
  world: readonly [number, number, number],
): PixelSlope | null {
  const rotated = rotateWorld(world, [pose[0], pose[1], pose[2]]);
  const depth = rotated[2] + pose[5];
  if (!Number.isFinite(depth) || depth <= MIN_DEPTH) return null;
  const u = (camera.fx * (rotated[0] + pose[3])) / depth + camera.cx;
  const v = (camera.fy * (rotated[1] + pose[4])) / depth + camera.cy;
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  return { u, v };
}

export function robustWeight(normalizedError: number): number {
  const ratio = normalizedError / CAUCHY_DELTA;
  return 1 / (1 + ratio * ratio);
}

export function robustCost(normalizedError: number): number {
  const ratio = normalizedError / CAUCHY_DELTA;
  return CAUCHY_DELTA * CAUCHY_DELTA * Math.log1p(ratio * ratio);
}

export function poseCost(frame: Frame, pose: Vec6): number | null {
  let cost = 0;
  for (const sample of frame.samples) {
    const error = normalizedError(frame, pose, sample);
    if (error === null) return null;
    cost += sample.weight * robustCost(error);
  }
  return cost;
}

export function reprojectionStats(frame: Frame, pose: Vec6): ResidualStats | null {
  let sum = 0;
  let maxError = 0;
  for (const sample of frame.samples) {
    const pixels = pixelError(frame, pose, sample);
    if (pixels === null) return null;
    sum += pixels * pixels;
    if (pixels > maxError) maxError = pixels;
  }
  return { rmsPixels: Math.sqrt(sum / frame.samples.length), maxErrorPixels: maxError };
}

export function canonicalRotation(
  rotation: readonly [number, number, number],
): readonly [number, number, number] {
  const angle = Math.hypot(rotation[0], rotation[1], rotation[2]);
  if (angle === 0 || angle <= Math.PI) return [rotation[0], rotation[1], rotation[2]];
  let reduced = angle % (2 * Math.PI);
  if (reduced > Math.PI) reduced -= 2 * Math.PI;
  const scale = reduced / angle;
  return [rotation[0] * scale, rotation[1] * scale, rotation[2] * scale];
}

export function stepTrusted(step: Vec6, pose: Vec6): boolean {
  return rotationSize(step) <= 0.7 && translationSize(step) <= 0.5 * depthOf(pose);
}

export function stepConverged(step: Vec6, pose: Vec6): boolean {
  return rotationSize(step) < 1e-5 && translationSize(step) < 1e-5 * depthOf(pose);
}

export function parameterStep(pose: Vec6, index: number): number {
  if (index < 3) return 1e-6;
  const magnitude = Math.max(1, Math.abs(pose[3]), Math.abs(pose[4]), Math.abs(pose[5]));
  return 1e-6 * magnitude;
}

function normalizedError(frame: Frame, pose: Vec6, sample: Sample): number | null {
  const pixels = pixelError(frame, pose, sample);
  if (pixels === null || frame.scale <= 0) return null;
  return pixels / frame.scale;
}

function pixelError(frame: Frame, pose: Vec6, sample: Sample): number | null {
  const projected = projectSample(frame.camera, pose, sample.world);
  if (projected === null) return null;
  return Math.hypot(projected.u - sample.image[0], projected.v - sample.image[1]);
}

function rotationSize(step: Vec6): number {
  return Math.hypot(step[0], step[1], step[2]);
}

function translationSize(step: Vec6): number {
  return Math.hypot(step[3], step[4], step[5]);
}

function depthOf(pose: Vec6): number {
  return Math.max(1, Math.abs(pose[5]));
}
