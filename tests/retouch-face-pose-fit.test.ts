import assert from "node:assert/strict";
import { it } from "node:test";
import { fitFacePose, type FacePoseFit, type PoseCorrespondence } from "../ui/src/lib/retouch/facePoseFit.ts";

const BASE_WIDTH = 1536;
const BASE_HEIGHT = 2048;
const CLOUD = [
  [-1.8, -1.1, 0.4],
  [-0.6, -1.5, -0.7],
  [0.4, -1.2, 0.9],
  [1.7, -0.8, -0.3],
  [1.5, 0.6, 0.8],
  [0.7, 1.4, -0.5],
  [-0.3, 1.2, 1.1],
  [-1.6, 0.7, -0.9],
  [0.2, 0.1, -1.3],
  [-0.9, 0.2, 0.6],
] as const;

type Vec3 = readonly [number, number, number];

function rotate(world: Vec3, rotation: Vec3): Vec3 {
  const [rx, ry, rz] = rotation;
  const angle = Math.hypot(rx, ry, rz);
  if (angle === 0) return world;
  const kx = rx / angle;
  const ky = ry / angle;
  const kz = rz / angle;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const turn = 1 - cosine;
  const r00 = turn * kx * kx + cosine;
  const r01 = turn * kx * ky - sine * kz;
  const r02 = turn * kx * kz + sine * ky;
  const r10 = turn * ky * kx + sine * kz;
  const r11 = turn * ky * ky + cosine;
  const r12 = turn * ky * kz - sine * kx;
  const r20 = turn * kz * kx - sine * ky;
  const r21 = turn * kz * ky + sine * kx;
  const r22 = turn * kz * kz + cosine;
  return [
    r00 * world[0] + r01 * world[1] + r02 * world[2],
    r10 * world[0] + r11 * world[1] + r12 * world[2],
    r20 * world[0] + r21 * world[1] + r22 * world[2],
  ];
}

function project(world: Vec3, rotation: Vec3, translation: Vec3, width: number, height: number): readonly [number, number, number] {
  const rotated = rotate(world, rotation);
  const x = rotated[0] + translation[0];
  const y = rotated[1] + translation[1];
  const z = rotated[2] + translation[2];
  const focal = Math.max(width, height);
  return [focal * x / z + width / 2, focal * y / z + height / 2, z];
}

function correspondences(rotation: Vec3, translation: Vec3, width: number, height: number): PoseCorrespondence[] {
  return CLOUD.map((world) => {
    const [u, v] = project(world, rotation, translation, width, height);
    return { world, image: [u, v] };
  });
}

function residual(points: readonly PoseCorrespondence[], fit: FacePoseFit, width: number, height: number): { rms: number; max: number } {
  let sum = 0;
  let max = 0;
  for (const point of points) {
    const [u, v] = project(point.world, fit.pose.rotation, fit.pose.translation, width, height);
    const error = Math.hypot(u - point.image[0], v - point.image[1]);
    sum += error * error;
    if (error > max) max = error;
  }
  return { rms: Math.sqrt(sum / points.length), max };
}

function assertPose(fit: FacePoseFit | null, rotation: Vec3, translation: Vec3, rotationTolerance: number, translationTolerance: number): FacePoseFit {
  assert.ok(fit);
  assert.ok(fit.iterations >= 1 && fit.iterations <= 100);
  for (let index = 0; index < 3; index += 1) {
    assert.ok(Math.abs(fit.pose.rotation[index] - rotation[index]) <= rotationTolerance);
    assert.ok(Math.abs(fit.pose.translation[index] - translation[index]) <= translationTolerance);
  }
  return fit;
}

function recover(rotation: Vec3, translation: Vec3): void {
  const points = correspondences(rotation, translation, BASE_WIDTH, BASE_HEIGHT);
  const fit = assertPose(fitFacePose(points, BASE_WIDTH, BASE_HEIGHT), rotation, translation, 0.02, 0.08);
  const error = residual(points, fit, BASE_WIDTH, BASE_HEIGHT);
  assert.ok(error.rms < 0.05);
  assert.ok(Math.abs(fit.rmsPixels - error.rms) < 1e-6);
  assert.ok(Math.abs(fit.maxErrorPixels - error.max) < 1e-6);
  for (const point of points) {
    assert.ok(project(point.world, fit.pose.rotation, fit.pose.translation, BASE_WIDTH, BASE_HEIGHT)[2] > 0);
  }
}

it("recovers a frontal pose and reports the full reprojection error", () => {
  recover([0, 0, 0], [0, 0, 50]);
});

it("recovers yaw of 0.6 radians", () => {
  recover([0, 0.6, 0], [0.4, -0.8, 62]);
});

it("recovers yaw of -0.6 radians", () => {
  recover([0, -0.6, 0], [-0.7, 1.1, 58]);
});

it("recovers roll of 0.3 radians", () => {
  recover([0, 0, 0.3], [-1.2, 1.4, 55]);
});

it("recovers a translated pose", () => {
  recover([0.05, -0.08, 0.04], [3.2, -2.5, 70]);
});

it("preserves pose rotation and pixel error when world units change", () => {
  const points = correspondences([0.04, 0.22, -0.12], [1.1, -0.6, 66], BASE_WIDTH, BASE_HEIGHT);
  const base = fitFacePose(points, BASE_WIDTH, BASE_HEIGHT);
  assert.ok(base);
  for (const factor of [0.01, 0.1, 10, 100]) {
    const scaled = points.map(point => ({ ...point, world: [point.world[0] * factor, point.world[1] * factor, point.world[2] * factor] as const }));
    const fit = fitFacePose(scaled, BASE_WIDTH, BASE_HEIGHT);
    assert.ok(fit, `world unit factor ${factor}`);
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(Math.abs(fit.pose.rotation[axis] - base.pose.rotation[axis]) < 1e-5);
      assert.ok(Math.abs(fit.pose.translation[axis] / factor - base.pose.translation[axis]) < 1e-4);
    }
    assert.ok(Math.abs(fit.rmsPixels - base.rmsPixels) < 1e-5);
  }
});

it("keeps a noisy outlier in the raw error while recovering the pose", () => {
  const rotation: Vec3 = [0.02, -0.15, 0.08];
  const translation: Vec3 = [0.6, -0.4, 64];
  const points = correspondences(rotation, translation, BASE_WIDTH, BASE_HEIGHT).map((point, index) => {
    const noise = gaussian(index + 3) * 0.35;
    const outlier = index === 4 ? 48 : 0;
    return { world: point.world, image: [point.image[0] + noise, point.image[1] + noise * 0.5 + outlier] as const };
  });
  const fit = assertPose(fitFacePose(points, BASE_WIDTH, BASE_HEIGHT), rotation, translation, 0.03, 0.2);
  const error = residual(points, fit, BASE_WIDTH, BASE_HEIGHT);
  assert.ok(Math.abs(fit.rmsPixels - error.rms) < 1e-6);
  assert.ok(Math.abs(fit.maxErrorPixels - error.max) < 1e-6);
  assert.ok(fit.maxErrorPixels > 30);
  assert.ok(fit.rmsPixels > 8);
});

it("keeps pose and scales raw error when the same aspect and coordinates scale", () => {
  const rotation: Vec3 = [0.04, 0.22, -0.12];
  const translation: Vec3 = [1.1, -0.6, 66];
  const base = correspondences(rotation, translation, BASE_WIDTH, BASE_HEIGHT).map((point, index) => ({
    world: point.world,
    image: [point.image[0] + gaussian(index + 11) * 1.6, point.image[1] + gaussian(index + 29) * 1.6] as const,
  }));
  const fits = [0.5, 1, 2].map((factor) => {
    const points = base.map((point) => ({ world: point.world, image: [point.image[0] * factor, point.image[1] * factor] as const }));
    return fitFacePose(points, BASE_WIDTH * factor, BASE_HEIGHT * factor);
  });
  const [half, full, twice] = fits;
  assert.ok(half && full && twice);
  for (const fit of [half, twice]) {
    for (let index = 0; index < 3; index += 1) {
      assert.ok(Math.abs(fit.pose.rotation[index] - full.pose.rotation[index]) < 0.005);
      assert.ok(Math.abs(fit.pose.translation[index] - full.pose.translation[index]) < 0.05);
    }
  }
  assert.ok(ratioNear(half.rmsPixels, full.rmsPixels, 0.5));
  assert.ok(ratioNear(twice.rmsPixels, full.rmsPixels, 2));
  assert.ok(ratioNear(half.maxErrorPixels, full.maxErrorPixels, 0.5));
  assert.ok(ratioNear(twice.maxErrorPixels, full.maxErrorPixels, 2));
});

it("rejects bad input, planar geometry, and scrambled points, and keeps behind-camera pixels in front", () => {
  const good = correspondences([0, 0.1, 0], [0, 0, 52], BASE_WIDTH, BASE_HEIGHT);
  assert.equal(fitFacePose(good.slice(0, 5), BASE_WIDTH, BASE_HEIGHT), null);
  assert.equal(fitFacePose(good, 0, BASE_HEIGHT), null);
  assert.equal(fitFacePose(good, BASE_WIDTH, Number.NaN), null);
  const weighted = good.map((point, index) => ({ ...point, weight: index < 5 ? 0 : 1 }));
  assert.equal(fitFacePose(weighted, BASE_WIDTH, BASE_HEIGHT), null);
  const planar = good.map((point) => ({ world: [point.world[0], point.world[1], 0.2] as const, image: point.image }));
  assert.equal(fitFacePose(planar, BASE_WIDTH, BASE_HEIGHT), null);
  const behind = correspondences([0, 0.2, 0], [0, 0, -48], BASE_WIDTH, BASE_HEIGHT);
  const frontTwin = fitFacePose(behind, BASE_WIDTH, BASE_HEIGHT);
  assert.ok(frontTwin);
  assert.ok(frontTwin.pose.translation[2] > 0);
  const twinError = residual(behind, frontTwin, BASE_WIDTH, BASE_HEIGHT);
  assert.ok(Math.abs(frontTwin.rmsPixels - twinError.rms) < 1e-6);
  assert.ok(Math.abs(frontTwin.maxErrorPixels - twinError.max) < 1e-6);
  assert.ok(twinError.rms < Math.max(BASE_WIDTH, BASE_HEIGHT) * .01);
  assert.ok(twinError.max < Math.max(BASE_WIDTH, BASE_HEIGHT) * .02);
  for (const point of behind) {
    const depth = project(point.world, frontTwin.pose.rotation, frontTwin.pose.translation, BASE_WIDTH, BASE_HEIGHT)[2];
    assert.ok(depth > 0);
  }
  for (const factor of [0.5, 1, 2]) {
    const scrambled = good.map((point, index) => {
      const other = good[(index * 3 + 1) % good.length];
      return { world: point.world, image: [other.image[0] * factor, other.image[1] * factor] as const };
    });
    assert.equal(fitFacePose(scrambled, BASE_WIDTH * factor, BASE_HEIGHT * factor), null);
  }
});

function ratioNear(actual: number, base: number, factor: number): boolean {
  return base > 1e-6 && Math.abs(actual / base - factor) < 0.08;
}

function gaussian(seed: number): number {
  const u = Math.max(unit(seed), 1e-12);
  const v = unit(seed + 97);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(Math.PI * 2 * v);
}

function unit(seed: number): number {
  let value = seed >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
}
