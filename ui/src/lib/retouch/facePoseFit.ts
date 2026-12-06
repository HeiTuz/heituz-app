import {
  accumulateNormal,
  add6,
  addDamping,
  bump6,
  negate6,
  solveLeastSquares6,
  zeros36,
  zeros6,
  type Vec6,
} from "./facePoseLinear.ts";
import {
  canonicalRotation,
  centers,
  imageSpan,
  parameterStep,
  poseCost,
  projectSample,
  reprojectionStats,
  robustWeight,
  rotateWorld,
  stepConverged,
  stepTrusted,
  type Center,
  type Frame,
  type Sample,
} from "./facePoseMath.ts";

const MIN_POINTS = 6;
const MIN_VOLUME = 1e-8;
const MIN_IMAGE_SPAN = 1e-3;
const MIN_DEPTH = 1e-4;
const MAX_ITERATIONS = 100;
const LAMBDA_MAX = 1e12;
const EXPLAINED_NORM = 0.2;

export interface PoseCorrespondence {
  readonly world: readonly [number, number, number];
  readonly image: readonly [number, number];
  readonly weight?: number;
}

export interface FacePoseFit {
  readonly pose: {
    readonly translation: readonly [number, number, number];
    readonly rotation: readonly [number, number, number];
  };
  readonly rmsPixels: number;
  readonly maxErrorPixels: number;
  readonly iterations: number;
}

interface PlanarAlign {
  readonly angle: number;
  readonly scale: number;
}

interface Refined {
  readonly pose: Vec6;
  readonly iterations: number;
  readonly converged: boolean;
}

export function fitFacePose(
  points: readonly PoseCorrespondence[],
  width: number,
  height: number,
): FacePoseFit | null {
  const frame = prepareFrame(points, width, height);
  if (frame === null) return null;
  const seed = seedPose(frame);
  if (seed === null) return null;
  const refined = levenbergMarquardt(frame, seed);
  if (refined === null) return null;
  return measureFit(frame, refined);
}

function prepareFrame(points: readonly PoseCorrespondence[], width: number, height: number): Frame | null {
  if (!Array.isArray(points) || !positiveSize(width) || !positiveSize(height)) return null;
  const samples = collectSamples(points);
  if (samples === null || !cloudSupported(samples)) return null;
  const scale = imageSpan(samples);
  if (scale < MIN_IMAGE_SPAN) return null;
  const focal = Math.max(width, height);
  return { samples, scale, camera: { fx: focal, fy: focal, cx: width / 2, cy: height / 2 } };
}

function positiveSize(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function collectSamples(points: readonly PoseCorrespondence[]): readonly Sample[] | null {
  const samples: Sample[] = [];
  for (const point of points) {
    const sample = readSample(point);
    if (sample) samples.push(sample);
  }
  return samples.length >= MIN_POINTS ? samples : null;
}

function readSample(point: PoseCorrespondence): Sample | null {
  if (point === null || typeof point !== "object") return null;
  const world = point.world;
  const image = point.image;
  if (!world || !image || world.length < 3 || image.length < 2) return null;
  const weight = point.weight ?? 1;
  const x = world[0];
  const y = world[1];
  const z = world[2];
  const u = image[0];
  const v = image[1];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(weight) || weight <= 0) return null;
  return { world: [x, y, z], image: [u, v], weight };
}

function cloudSupported(samples: readonly Sample[]): boolean {
  const volume = covarianceVolume(samples);
  return volume !== null && volume >= MIN_VOLUME;
}

function covarianceVolume(samples: readonly Sample[]): number | null {
  const moments = centeredMoments(samples);
  if (moments.radius <= 1e-12) return null;
  const det = moments.xx * (moments.yy * moments.zz - moments.yz * moments.yz)
    - moments.xy * (moments.xy * moments.zz - moments.yz * moments.xz)
    + moments.xz * (moments.xy * moments.yz - moments.yy * moments.xz);
  return det / (moments.radius * moments.radius * moments.radius);
}

function centeredMoments(samples: readonly Sample[]): {
  xx: number; yy: number; zz: number; xy: number; xz: number; yz: number; radius: number;
} {
  const center = centers(samples);
  let xx = 0;
  let yy = 0;
  let zz = 0;
  let xy = 0;
  let xz = 0;
  let yz = 0;
  let radius = 0;
  const count = samples.length;
  for (const sample of samples) {
    const x = sample.world[0] - center.world[0];
    const y = sample.world[1] - center.world[1];
    const z = sample.world[2] - center.world[2];
    xx += x * x;
    yy += y * y;
    zz += z * z;
    xy += x * y;
    xz += x * z;
    yz += y * z;
    radius += x * x + y * y + z * z;
  }
  return {
    xx: xx / count, yy: yy / count, zz: zz / count,
    xy: xy / count, xz: xz / count, yz: yz / count, radius: radius / count,
  };
}

function seedPose(frame: Frame): Vec6 | null {
  const center = centers(frame.samples);
  const roll = rollAlignment(frame.samples, center);
  if (roll === null) return null;
  const yaw = yawAlignment(frame.samples, center, roll.angle);
  if (yaw) {
    const posed = poseFromAlign(frame, center, [0, yaw.angle, roll.angle], yaw.scale);
    if (posed) return posed;
  }
  return poseFromAlign(frame, center, [0, 0, roll.angle], roll.scale);
}

function poseFromAlign(
  frame: Frame,
  center: Center,
  rotation: readonly [number, number, number],
  scale: number,
): Vec6 | null {
  const pose = translationSeed(frame, center, rotation, frame.camera.fx / scale);
  if (pose === null || poseCost(frame, pose) === null) return null;
  return pose;
}

function rollAlignment(samples: readonly Sample[], center: Center): PlanarAlign | null {
  let spread = 0;
  let along = 0;
  let across = 0;
  for (const sample of samples) {
    const x = sample.world[0] - center.world[0];
    const y = sample.world[1] - center.world[1];
    const du = sample.image[0] - center.image[0];
    const dv = sample.image[1] - center.image[1];
    spread += x * x + y * y;
    along += x * du + y * dv;
    across += x * dv - y * du;
  }
  if (spread <= 1e-10) return null;
  const scale = Math.hypot(along, across) / spread;
  if (scale <= 1e-10) return null;
  return { angle: Math.atan2(across, along), scale };
}

function yawAlignment(samples: readonly Sample[], center: Center, roll: number): PlanarAlign | null {
  const cosine = Math.cos(roll);
  const sine = Math.sin(roll);
  let xx = 0;
  let xz = 0;
  let zz = 0;
  let xu = 0;
  let zu = 0;
  for (const sample of samples) {
    const x = sample.world[0] - center.world[0];
    const y = sample.world[1] - center.world[1];
    const z = sample.world[2] - center.world[2];
    const rolledX = cosine * x - sine * y;
    const du = sample.image[0] - center.image[0];
    xx += rolledX * rolledX;
    xz += rolledX * z;
    zz += z * z;
    xu += rolledX * du;
    zu += z * du;
  }
  const det = xx * zz - xz * xz;
  if (det <= 1e-8 * Math.max(1, xx * zz)) return null;
  const cosineScale = (zz * xu - xz * zu) / det;
  const sineScale = (xx * zu - xz * xu) / det;
  const scale = Math.hypot(cosineScale, sineScale);
  if (scale <= 1e-10 || cosineScale <= 0) return null;
  return { angle: Math.atan2(sineScale, cosineScale), scale };
}

function translationSeed(
  frame: Frame,
  center: Center,
  rotation: readonly [number, number, number],
  depth: number,
): Vec6 | null {
  if (!Number.isFinite(depth) || depth <= MIN_DEPTH) return null;
  const rotated = rotateWorld(center.world, rotation);
  const tx = ((center.image[0] - frame.camera.cx) * depth) / frame.camera.fx - rotated[0];
  const ty = ((center.image[1] - frame.camera.cy) * depth) / frame.camera.fy - rotated[1];
  const tz = depth - rotated[2];
  if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) return null;
  return [rotation[0], rotation[1], rotation[2], tx, ty, tz];
}

function levenbergMarquardt(frame: Frame, seed: Vec6): Refined | null {
  let pose = seed;
  let lambda = 1e-3;
  let previous = poseCost(frame, pose);
  if (previous === null) return null;
  let iterations = 0;
  let converged = false;
  for (let attempt = 0; attempt < MAX_ITERATIONS; attempt += 1) {
    iterations = attempt + 1;
    const delta = dampedStep(frame, pose, lambda);
    if (delta === null || !stepTrusted(delta, pose)) {
      const raised = raiseLambda(lambda);
      if (raised === null) break;
      lambda = raised;
      continue;
    }
    const next = poseCost(frame, add6(pose, delta));
    if (next !== null && next <= previous) {
      pose = add6(pose, delta);
      previous = next;
      lambda = Math.max(lambda * 0.1, 1e-8);
      converged = stepConverged(delta, pose);
      if (converged) break;
      continue;
    }
    const raised = raiseLambda(lambda);
    if (raised === null) break;
    lambda = raised;
  }
  return { pose, iterations, converged };
}

function dampedStep(frame: Frame, pose: Vec6, lambda: number): Vec6 | null {
  const system = normalSystem(frame, pose);
  if (system === null) return null;
  return solveLeastSquares6(addDamping(system.matrix, lambda), negate6(system.rhs));
}

function raiseLambda(lambda: number): number | null {
  const next = lambda * 10;
  return next > LAMBDA_MAX ? null : next;
}

function normalSystem(frame: Frame, pose: Vec6): { matrix: number[]; rhs: number[] } | null {
  const matrix = zeros36();
  const rhs = zeros6();
  for (const sample of frame.samples) {
    const projected = projectSample(frame.camera, pose, sample.world);
    const jacobian = pointJacobian(frame, pose, sample.world);
    if (projected === null || jacobian === null) return null;
    const residualU = (projected.u - sample.image[0]) / frame.scale;
    const residualV = (projected.v - sample.image[1]) / frame.scale;
    const weight = sample.weight * robustWeight(Math.hypot(residualU, residualV));
    accumulateNormal(matrix, rhs, jacobian.u, jacobian.v, residualU, residualV, weight);
  }
  return { matrix, rhs };
}

function pointJacobian(
  frame: Frame,
  pose: Vec6,
  world: readonly [number, number, number],
): { u: number[]; v: number[] } | null {
  const base = projectSample(frame.camera, pose, world);
  if (base === null) return null;
  const du = [0, 0, 0, 0, 0, 0];
  const dv = [0, 0, 0, 0, 0, 0];
  for (let index = 0; index < 6; index += 1) {
    const step = parameterStep(pose, index);
    const slope = finiteSlope(frame, pose, world, base, index, step);
    if (slope === null) return null;
    du[index] = slope.u / frame.scale;
    dv[index] = slope.v / frame.scale;
  }
  return { u: du, v: dv };
}

function finiteSlope(
  frame: Frame,
  pose: Vec6,
  world: readonly [number, number, number],
  base: { readonly u: number; readonly v: number },
  index: number,
  step: number,
): { readonly u: number; readonly v: number } | null {
  const forward = projectSample(frame.camera, bump6(pose, index, step), world);
  const backward = projectSample(frame.camera, bump6(pose, index, -step), world);
  if (forward && backward) {
    return { u: (forward.u - backward.u) / (2 * step), v: (forward.v - backward.v) / (2 * step) };
  }
  if (forward) return { u: (forward.u - base.u) / step, v: (forward.v - base.v) / step };
  if (backward) return { u: (base.u - backward.u) / step, v: (base.v - backward.v) / step };
  return null;
}

function measureFit(frame: Frame, refined: Refined): FacePoseFit | null {
  const stats = reprojectionStats(frame, refined.pose);
  if (stats === null || !refined.converged || !stablePose(frame, refined.pose) || !poseExplains(frame, refined.pose)) return null;
  const pose = refined.pose;
  return {
    pose: {
      translation: [pose[3], pose[4], pose[5]],
      rotation: canonicalRotation([pose[0], pose[1], pose[2]]),
    },
    rmsPixels: stats.rmsPixels,
    maxErrorPixels: stats.maxErrorPixels,
    iterations: refined.iterations,
  };
}

function poseExplains(frame: Frame, pose: Vec6): boolean {
  let explained = 0;
  for (const sample of frame.samples) {
    const projected = projectSample(frame.camera, pose, sample.world);
    if (projected === null) return false;
    const normalized = Math.hypot(projected.u - sample.image[0], projected.v - sample.image[1]) / frame.scale;
    if (normalized <= EXPLAINED_NORM) explained += 1;
  }
  return explained >= MIN_POINTS;
}

function stablePose(frame: Frame, pose: Vec6): boolean {
  const system = normalSystem(frame, pose);
  return system !== null && solveLeastSquares6(system.matrix, system.rhs) !== null;
}
