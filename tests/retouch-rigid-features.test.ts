import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, withFaceValue, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { forwardLandmark } from "../ui/src/lib/retouch/landmarkWarp.ts";
import { yawScale } from "../ui/src/lib/retouch/face/referenceContour.ts";
import { estimatedForeheadRing } from "../ui/src/lib/retouch/face/rigidFeatures.ts";
import { topologyOf } from "../ui/src/lib/retouch/face/topology.ts";
import type { DetectionResult } from "../ui/src/lib/retouch/detectTypes.ts";
import { minJacobian, realDetection, realLandmarks as L } from "./_retouchFaceRealFixture.ts";

const SIZE = 512, detection = realDetection();

function shiftAt(key: FaceKey, value: number, indices: readonly number[]) {
  const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
  applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, key, value), detection);
  return indices.map((index) => {
    const moved = forwardLandmark(L[index], map);
    return [(moved.x - L[index].x) * SIZE, (moved.y - L[index].y) * SIZE] as const;
  });
}

const spread = (moves: readonly (readonly [number, number])[]) => Math.max(...moves.map(([x, y]) => Math.hypot(x - moves[0][0], y - moves[0][1])));
const size = (moves: readonly (readonly [number, number])[]) => Math.max(...moves.map(([x, y]) => Math.hypot(x, y)));

it("brow keys carry the outer end with the inner end", () => {
  for (const key of ["browPosition", "browDistance"] as const) for (const value of [-100, 100]) {
    const moves = shiftAt(key, value, [46, 53, 52, 65, 55, 70, 63, 105, 66, 107]);
    assert.ok(size(moves) > 3, `${key} ${value} barely moved`);
    assert.ok(spread(moves) < size(moves) * 0.15, `${key} ${value} bent the brow: ${spread(moves)} of ${size(moves)}`);
  }
});

it("proportion keys carry the lips as one piece", () => {
  for (const key of ["philtrum", "middleSection", "lowerSection"] as const) for (const value of [-100, 100]) {
    const moves = shiftAt(key, value, [61, 291, 0, 17, 13, 14, 37, 267]);
    assert.ok(size(moves) > 2, `${key} ${value} barely moved`);
    assert.ok(spread(moves) < size(moves) * 0.15, `${key} ${value} bent the lips: ${spread(moves)} of ${size(moves)}`);
  }
});

it("nose shift carries the bridge, tip and wings together", () => {
  for (const value of [-100, 100]) {
    const moves = shiftAt("noseShift", value, [6, 197, 195, 1, 2, 98, 327]);
    assert.ok(size(moves) > 2);
    assert.ok(spread(moves) < size(moves) * 0.25, `bent the nose: ${spread(moves)} of ${size(moves)}`);
  }
});

it("mouth shift and height carry the corners and the bow together", () => {
  for (const key of ["mouthShift", "mouthVertical"] as const) for (const value of [-100, 100]) {
    const moves = shiftAt(key, value, [61, 291, 0, 17, 13, 14]);
    assert.ok(size(moves) > 2);
    assert.ok(spread(moves) < size(moves) * 0.15, `${key} ${value} bent the mouth: ${spread(moves)} of ${size(moves)}`);
  }
});

it("every rigid key stays unfolded at both ends", () => {
  for (const key of ["foreheadHeight", "foreheadWidth", "hairline", "noseBridge", "noseTip", "eyeInner", "eyeOuter", "lipMShape", "chinTaper", "browPosition", "browDistance", "browTilt", "philtrum", "middleSection", "lowerSection", "noseSize", "noseLength", "noseShift", "noseWidth", "mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "mouthTilt"] as const) for (const value of [-100, 100]) {
    const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
    applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, key, value), detection);
    assert.ok(minJacobian(map) > 0.2, `${key} ${value}`);
  }
});

it("nose tip gathers toward the tip top and leaves the wings", () => {
  for (const value of [-100, 100]) assert.ok(size(shiftAt("noseTip", value, [129, 358])) < 0.05, `wings moved at ${value}`);
  const low = shiftAt("noseTip", -100, [1, 2]), high = shiftAt("noseTip", 100, [1, 2]);
  assert.ok(low.every(([, dy]) => dy < -0.5), `-100 ${JSON.stringify(low)}`);
  assert.ok(high.every(([, dy]) => dy > 0.5), `+100 ${JSON.stringify(high)}`);
});

it("eye corner keys keep the surrounding mesh from collapsing at both ends", () => {
  for (const key of ["eyeInner", "eyeOuter"] as const) for (const value of [-100, 100]) {
    const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
    applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, key, value), detection);
    assert.ok(minJacobian(map) >= 0.5, `${key} ${value}`);
  }
});

it("the outer corner + end keeps its area", () => {
  const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
  applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, "eyeOuter", 100), detection);
  assert.ok(minJacobian(map) >= 0.58, `eyeOuter 100 J ${minJacobian(map)}`);
});

it("eye corners keep their move on a coarse map", () => {
  const asp = detection.original.width / detection.original.height;
  const fw = Math.hypot((L[454].x - L[234].x) * asp, L[454].y - L[234].y);
  const move = (key: FaceKey, n: number, index: number) => {
    const map = bodyDisplacement(DEFAULT_BODY, n, n);
    applyFaceWarp(map.data, n, n, withFaceValue(DEFAULT_FACE, key, 100), detection);
    const moved = forwardLandmark(L[index], map);
    return Math.hypot((moved.x - L[index].x) * asp, moved.y - L[index].y);
  };
  assert.ok(move("eyeInner", 48, 133) >= 0.8 * 0.02 * fw);
  assert.ok(move("eyeOuter", 48, 33) / move("eyeOuter", 512, 33) >= 0.85);
  const corner = move("eyeOuter", 48, 33);
  for (const brow of [70, 46, 300, 276]) assert.ok(move("eyeOuter", 48, brow) <= 0.25 * corner, `brow ${brow}`);
});

function coveredDetection(hair: number): DetectionResult {
  const classes = Array.from({ length: 6 }, () => new Float32Array(64 * 64));
  classes[1].fill(hair);
  classes[3].fill(1 - hair);
  return { ...detection, segmentation: { width: 64, height: 64, classes } };
}

function foreheadMap(key: FaceKey, value: number, detected = coveredDetection(0)) {
  const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
  applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, key, value), detected);
  return map;
}

const aspect = detection.original.width / detection.original.height;
const upper = estimatedForeheadRing(L, topologyOf(detection), aspect);
const upperPoint = { x: upper.ring[3].x / aspect, y: upper.ring[3].y, z: 0 };
const movedDistance = (map: ReturnType<typeof foreheadMap>, point = upperPoint) => {
  const moved = forwardLandmark(point, map);
  return Math.hypot((moved.x - point.x) * aspect, moved.y - point.y) * SIZE;
};

it("estimated forehead extends above the detected oval and scales with the face", () => {
  const scaled = L.map((p) => ({ ...p, x: p.x * 0.6, y: p.y * 0.6 }));
  const smaller = estimatedForeheadRing(scaled, topologyOf(detection), aspect);
  assert.equal(upper.estimated, true);
  assert.ok(upperPoint.y < L[10].y - 0.01);
  assert.ok(Math.abs(smaller.height - upper.height * 0.6) < 1e-9);
  upper.ring.forEach((p, i) => assert.ok(Math.hypot(smaller.ring[i].x - p.x * 0.6, smaller.ring[i].y - p.y * 0.6) < 1e-9));
});

it("forehead keys move the estimated upper band in opposite directions and keep eyes and brows still", () => {
  for (const key of ["foreheadHeight", "foreheadWidth", "hairline"] as const) {
    const probe = key === "foreheadWidth" ? L[103] : upperPoint;
    const ends = [-100, 100].map((value) => foreheadMap(key, value));
    const moves = ends.map((map) => {
      assert.ok(movedDistance(map, probe) > 2, `${key} upper band barely moved`);
      for (const index of topologyOf(detection).eyesAndBrows) assert.ok(movedDistance(map, L[index]) < 0.15, `${key} moved protected landmark ${index}`);
      assert.ok(minJacobian(map) > 0.2, `${key} folded upper forehead`);
      const p = forwardLandmark(probe, map);
      return key === "foreheadWidth" ? p.x - probe.x : p.y - probe.y;
    });
    assert.ok(moves[0] * moves[1] < 0, `${key} ends do not oppose`);
  }
});

function maxJacobian(map: ReturnType<typeof foreheadMap>): number {
  let max = -Infinity;
  const at = (x: number, y: number, axis: number) => map.data[(y * SIZE + x) * 2 + axis];
  for (let y = 1; y < SIZE - 1; y += 1) for (let x = 1; x < SIZE - 1; x += 1) {
    const sxx = at(x + 1, y, 0) - at(x - 1, y, 0), sxy = at(x, y + 1, 0) - at(x, y - 1, 0);
    const syx = at(x + 1, y, 1) - at(x - 1, y, 1), syy = at(x, y + 1, 1) - at(x, y - 1, 1);
    max = Math.max(max, (sxx * syy - sxy * syx) * SIZE * SIZE / 4);
  }
  return max;
}

it("forehead keys stop above the estimated hairline and keep the mesh near-isometric", () => {
  const crown = { ...upperPoint, y: upperPoint.y - 0.25 * (L[454].x - L[234].x) * aspect };
  for (const key of ["foreheadHeight", "foreheadWidth", "hairline"] as const) for (const value of [-100, 100]) {
    const map = foreheadMap(key, value);
    assert.ok(movedDistance(map, crown) <= movedDistance(map) * 0.1, `${key} ${value} drags the crown`);
    assert.ok(minJacobian(map) >= 0.5 && maxJacobian(map) <= 2, `${key} ${value} J ${minJacobian(map)}..${maxJacobian(map)}`);
  }
});

/** The fixture head is turned (yaw share ~ -0.24); this copy mirrors the right-hand eye and cheek points about the bridge. */
const sym = L.map((p) => ({ ...p }));
for (const [l, r] of [[234, 454], [33, 263], [133, 362]] as const) sym[l] = { ...sym[l], x: 2 * L[168].x - L[r].x, y: L[r].y };
const symDetection = { ...detection, faces: [sym] };

it("forehead width moves mirror landmarks evenly on a frontal face", () => {
  assert.equal(yawScale(sym, detection.original.width, detection.original.height).share, 0);
  const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
  applyFaceWarp(map.data, SIZE, SIZE, withFaceValue(DEFAULT_FACE, "foreheadWidth", 100), symDetection);
  for (const [a, b] of [[332, 103], [297, 67]] as const) {
    const [first, second] = [a, b].map((index) => { const m = forwardLandmark(sym[index], map); return Math.hypot((m.x - sym[index].x) * SIZE * aspect, (m.y - sym[index].y) * SIZE); });
    assert.ok(Math.max(first, second) <= Math.min(first, second) * 1.3, `${a}/${b}: ${first} against ${second}`);
  }
});

it("a turned head keeps the nearer side and scales the farther side down, a frontal head not at all", () => {
  const W = detection.original.width, H = detection.original.height;
  const turned = yawScale(L, W, H), frontal = yawScale(sym, W, H);
  assert.equal(frontal.at({ x: 3, y: 4 }), 1);
  assert.ok(turned.share < 0);
  const px = (i: number) => ({ x: L[i].x * W, y: L[i].y * H });
  assert.equal(turned.at(px(234)), 1);
  assert.ok(Math.abs(turned.at(px(454)) - (1 + 2 * turned.share)) < 1e-9);
  const [near, far] = shiftAt("foreheadWidth", 100, [103, 332]).map(([x, y]) => Math.hypot(x, y));
  assert.ok(near > far, `103 moved ${near}, 332 moved ${far}`);
});

it("a near-profile with a width end past the bridge still shrinks the far side", () => {
  const W = detection.original.width, H = detection.original.height;
  const P = L.map((p) => ({ ...p })); P[234] = { ...P[234], x: L[168].x + 0.01 };
  const y = yawScale(P, W, H);
  assert.ok(y.share > 0);
  assert.ok(y.at({ x: P[33].x * W, y: P[33].y * H }) < 1);
  assert.equal(y.at({ x: P[454].x * W, y: P[454].y * H }), 1);
  assert.ok(y.at({ x: P[234].x * W, y: P[234].y * H }) < 1);
});

it("head turn does not tilt the jaw: chin length keeps its vertical move on both sides", () => {
  const [a, b] = shiftAt("chinLength", -100, [150, 379]).map(([, y]) => Math.abs(y));
  assert.ok(Math.max(a, b) <= Math.min(a, b) * 1.5, `150 moved ${a}, 379 moved ${b}`);
});

it("bangs reduce the entire forehead move without cutting strands at hair-mask edges", () => {
  for (const key of ["foreheadHeight", "foreheadWidth", "hairline"] as const) for (const value of [-100, 100]) {
    const bare = foreheadMap(key, value);
    const covered = foreheadMap(key, value, coveredDetection(1));
    const probe = key === "foreheadWidth" ? L[103] : { x: upper.ring[1].x / aspect, y: upper.ring[1].y, z: 0 };
    assert.ok(movedDistance(covered, probe) < movedDistance(bare, probe) * 0.3, `${key} ignored bangs`);
    assert.ok(minJacobian(covered) > 0.2);
  }
});

it("a selected face crop supplies hair coverage instead of the whole-image mask", () => {
  const covered = coveredDetection(1).segmentation;
  assert.ok(covered);
  const cropped = { ...coveredDetection(0), faceSegmentations: [{ faceIndex: 0, crop: { left: 0, top: 0, width: 1, height: 1 }, masks: covered }] };
  assert.ok(movedDistance(foreheadMap("foreheadHeight", 100, cropped)) < movedDistance(foreheadMap("foreheadHeight", 100)) * 0.3);
});

it("weak feature keys produce visible displacements at both ends", () => {
  const probes = [
    { key: "eyeInner", indices: [133, 362], minimum: 2.5 },
    { key: "eyeOuter", indices: [33, 263], minimum: 1.5 },
    { key: "lipMShape", indices: [37, 267], minimum: 1.5 },
    { key: "chinTaper", indices: [176, 400, 148, 377], minimum: 0.5 },
  ] as const;
  for (const { key, indices, minimum } of probes) for (const value of [-100, 100]) {
    assert.ok(size(shiftAt(key, value, indices)) > minimum, `${key} ${value} barely moved`);
  }
  const bridge = L[6], fw = Math.abs(L[454].x - L[234].x);
  const probe = { ...bridge, x: bridge.x + fw * 0.04 };
  for (const value of [-100, 100]) assert.ok(movedDistance(foreheadMap("noseBridge", value), probe) > 0.8, `noseBridge ${value} barely moved`);
});
