import assert from "node:assert/strict";
import { it } from "node:test";
import type { DetectionResult } from "../ui/src/lib/retouch/detectTypes.ts";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, withFaceValue, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { applyFeatureBlobs } from "../ui/src/lib/retouch/face/featureBlobs.ts";
import { applyContourRule } from "../ui/src/lib/retouch/face/referenceContourRule.ts";
import { applyRigidFeatures } from "../ui/src/lib/retouch/face/rigidFeatures.ts";
import { MAP_SIZE, cell, realDetection, realLandmarks, shiftAt } from "./_retouchFaceRealFixture.ts";

/** Current-version face (rigid forehead and chin, contour rule, blobs) with these keys at the given values. */
function realMap(values: Partial<Record<FaceKey, number>>, detection = realDetection()) {
  const face = Object.entries(values).reduce((acc, [key, value]) => withFaceValue(acc, key as FaceKey, value), DEFAULT_FACE);
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map;
}

const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
  148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109].map((i) => realLandmarks[i]);
const FW = realLandmarks[454].x - realLandmarks[234].x;

/** The fixture's mask with its hair folded into the background: a face disc and outside, nothing else. */
function faceOnly(): DetectionResult {
  const base = realDetection();
  const mask = base.segmentation!;
  const classes = mask.classes.map((plane) => plane.slice());
  classes[0] = classes[0].map((v, k) => v + classes[1][k]);
  classes[1] = new Float32Array(mask.width * mask.height);
  return { ...base, segmentation: { ...mask, classes } };
}

/** A mask that calls everything face skin: the person weight is 1 everywhere, which is how the keys drew before it. */
function everythingFace(): DetectionResult {
  const base = realDetection();
  const mask = base.segmentation!;
  const classes = mask.classes.map((_, k) => new Float32Array(mask.width * mask.height).fill(k === 3 ? 1 : 0));
  return { ...base, segmentation: { ...mask, classes } };
}

/** Same mask with a hand over the chin: class 2 replaces face skin below the mouth. */
function handOverChin(): DetectionResult {
  const base = realDetection();
  const mask = base.segmentation!;
  const classes = mask.classes.map((plane) => plane.slice());
  const lip = realLandmarks[17].y;
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    if ((y + 0.5) / mask.height < lip) continue;
    const k = y * mask.width + x;
    classes[2][k] = classes[3][k] + classes[1][k];
    classes[3][k] = 0;
    classes[1][k] = 0;
  }
  return { ...base, segmentation: { ...mask, classes } };
}

/** Same mask with bodySkin (class 2) neck below the chin, where the face outline ends. */
function neckBelowChin(): DetectionResult {
  const base = realDetection();
  const mask = base.segmentation!;
  const classes = mask.classes.map((plane) => plane.slice());
  const chin = realLandmarks[152];
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    const px = (x + 0.5) / mask.width, py = (y + 0.5) / mask.height;
    if (py <= chin.y || Math.abs(px - chin.x) > FW * 0.3) continue;
    const k = y * mask.width + x;
    classes[2][k] = 1;
    classes[0][k] = classes[1][k] = classes[3][k] = classes[4][k] = 0;
  }
  return { ...base, segmentation: { ...mask, classes } };
}

/** Inside the face outline and at least a feather width from it, where the hand rule applies in full. */
function deepInsideFace(x: number, y: number): boolean {
  let inside = false;
  for (let a = 0, b = OVAL.length - 1; a < OVAL.length; b = a++) {
    if ((OVAL[a].y > y) !== (OVAL[b].y > y) && x < (OVAL[b].x - OVAL[a].x) * (y - OVAL[a].y) / (OVAL[b].y - OVAL[a].y) + OVAL[a].x) inside = !inside;
  }
  return inside && distanceToFace(x, y) > 0.04;
}

const distanceToFace = (x: number, y: number) => Math.min(...OVAL.map((p) => Math.hypot(x - p.x, y - p.y)));

/** Largest displacement (px) of cells farther than `far` face widths from the face outline and not hair or skin. */
function farShift(key: FaceKey, detection: DetectionResult, far: number): number {
  const mask = faceOnly().segmentation!;
  const map = realMap({ [key]: 100 }, detection);
  let worst = 0;
  for (let y = 0; y < MAP_SIZE; y += 2) for (let x = 0; x < MAP_SIZE; x += 2) {
    const mx = Math.min(mask.width - 1, Math.floor(cell(x) * mask.width)), my = Math.min(mask.height - 1, Math.floor(cell(y) * mask.height));
    if (mask.classes[0][my * mask.width + mx] < 0.95 || distanceToFace(cell(x), cell(y)) < far * FW) continue;
    const [dx, dy] = shiftAt(map, x, y);
    worst = Math.max(worst, Math.hypot(dx, dy) * MAP_SIZE);
  }
  return worst;
}

it("keeps forehead keys off the background away from the face", () => {
  for (const key of ["foreheadHeight", "hairline", "foreheadWidth"] as FaceKey[]) {
    // Without any mask the geometric fade alone keeps the far field still.
    const bare = farShift(key, everythingFace(), 0.3), masked = farShift(key, faceOnly(), 0.3);
    assert.ok(bare < 1 && masked < 1, `${key}: ${bare.toFixed(2)} px bare, ${masked.toFixed(2)} px masked`);
  }
});

it("leaves the contour and chin keys still where a hand covers the chin", () => {
  const mask = handOverChin().segmentation!;
  const lip = realLandmarks[17].y;
  const underHand = (map: ReturnType<typeof realMap>) => {
    let worst = 0;
    for (let y = 0; y < MAP_SIZE; y += 1) for (let x = 0; x < MAP_SIZE; x += 1) {
      // The hand's own top edge is a hard step in this synthetic mask; stay clear of it. Below the chin the hand rule does not apply (that is neck).
      if (cell(y) < lip + 0.03 || !deepInsideFace(cell(x), cell(y)) || mask.classes[2][Math.floor(cell(y) * mask.height) * mask.width + Math.floor(cell(x) * mask.width)] < 0.95) continue;
      worst = Math.max(worst, Math.hypot(...shiftAt(map, x, y)) * MAP_SIZE);
    }
    return worst;
  };
  // chinTaper acts on the outline itself, which is not deep inside the face.
  for (const key of ["jawlineLength", "chinLength", "chinShape"] as FaceKey[]) {
    const free = underHand(realMap({ [key]: 100 })), covered = underHand(realMap({ [key]: 100 }, handOverChin()));
    assert.ok(free > 0.3, `${key} moves the chin without a hand: ${free.toFixed(2)} px`);
    assert.ok(covered < free / 5, `${key} stays still under the hand: ${free.toFixed(2)} -> ${covered.toFixed(2)} px`);
  }
});

it("does not take a bodySkin neck below the chin for a hand", () => {
  const chin = realLandmarks[152];
  const nearChin = (map: ReturnType<typeof realMap>) => {
    let worst = 0;
    for (let y = 0; y < MAP_SIZE; y += 1) for (let x = 0; x < MAP_SIZE; x += 1) {
      if (Math.hypot(cell(x) - chin.x, cell(y) - chin.y) > FW * 0.2) continue;
      worst = Math.max(worst, Math.hypot(...shiftAt(map, x, y)) * MAP_SIZE);
    }
    return worst;
  };
  for (const key of ["chinShape", "chinTaper"] as FaceKey[]) {
    const bare = nearChin(realMap({ [key]: 100 })), withNeck = nearChin(realMap({ [key]: 100 }, neckBelowChin()));
    assert.ok(bare > 3, `${key} moves the chin ${bare.toFixed(2)} px`);
    assert.ok(withNeck >= bare * 0.8, `${key}: ${bare.toFixed(2)} px -> ${withNeck.toFixed(2)} px with a neck`);
  }
});

/** The neck mask with a pose whose wrist (15) and index finger (19) are given in normalized coordinates; every other joint is invisible. */
function neckWithHand(joints: Partial<Record<number, { x: number; y: number }>>): DetectionResult {
  const pose = Array.from({ length: 33 }, (_, i) => ({ x: joints[i]?.x ?? 0, y: joints[i]?.y ?? 0, z: 0, visibility: joints[i] ? 0.9 : 0 }));
  return { ...neckBelowChin(), kinds: ["face", "pose", "segmentation"], poses: [pose] };
}

it("treats bodySkin near a visible wrist or finger below the chin as a hand", () => {
  const chin = realLandmarks[152];
  const belowChin = (map: ReturnType<typeof realMap>) => {
    let worst = 0;
    for (let y = 0; y < MAP_SIZE; y += 1) for (let x = 0; x < MAP_SIZE; x += 1) {
      if (cell(y) < chin.y + FW * 0.05 || cell(y) > chin.y + FW * 0.3 || Math.abs(cell(x) - chin.x) > FW * 0.2) continue;
      worst = Math.max(worst, Math.hypot(...shiftAt(map, x, y)) * MAP_SIZE);
    }
    return worst;
  };
  const hand = neckWithHand({ 15: { x: chin.x, y: chin.y + 0.25 * FW }, 19: { x: chin.x, y: chin.y + 0.1 * FW } });
  for (const key of ["jawlineLength", "chinLength"] as FaceKey[]) {
    const free = belowChin(realMap({ [key]: 100 }, neckBelowChin())), covered = belowChin(realMap({ [key]: 100 }, hand));
    assert.ok(free > 0.3, `${key} moves the neck area without a pose: ${free.toFixed(2)} px`);
    assert.ok(covered < free / 5, `${key} stays still under the hand: ${free.toFixed(2)} -> ${covered.toFixed(2)} px`);
  }
});

it("keeps a neck below the chin when the only visible wrist is far away", () => {
  const chin = realLandmarks[152];
  const nearChin = (map: ReturnType<typeof realMap>) => {
    let worst = 0;
    for (let y = 0; y < MAP_SIZE; y += 1) for (let x = 0; x < MAP_SIZE; x += 1) {
      if (Math.hypot(cell(x) - chin.x, cell(y) - chin.y) > FW * 0.2) continue;
      worst = Math.max(worst, Math.hypot(...shiftAt(map, x, y)) * MAP_SIZE);
    }
    return worst;
  };
  for (const key of ["chinShape", "chinTaper"] as FaceKey[]) {
    const bare = nearChin(realMap({ [key]: 100 }, neckBelowChin())), withWrist = nearChin(realMap({ [key]: 100 }, neckWithHand({ 15: { x: 0.05, y: 0.95 } })));
    assert.ok(withWrist >= bare * 0.8, `${key}: ${bare.toFixed(2)} px -> ${withWrist.toFixed(2)} px with a far wrist`);
  }
});

it("draws as before when the person weight is 1 everywhere", () => {
  const ones = { left: 0, top: 0, cw: 1, ch: 1, nx: 1, ny: 1, w: new Float32Array([1]) };
  const detection = realDetection();
  const face = ["foreheadHeight", "chinShape", "jaw", "eyeWidth"].reduce((acc, key) => withFaceValue(acc, key as FaceKey, 80), DEFAULT_FACE);
  const draw = (apply: (data: Float32Array, person?: typeof ones) => void, person?: typeof ones) => {
    const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
    apply(map.data, person);
    return map.data;
  };
  const steps = [
    (data: Float32Array, person?: typeof ones) => applyRigidFeatures(data, MAP_SIZE, MAP_SIZE, face, detection, person),
    (data: Float32Array, person?: typeof ones) => applyContourRule(data, MAP_SIZE, MAP_SIZE, face, detection, undefined, person),
    (data: Float32Array, person?: typeof ones) => applyFeatureBlobs(data, MAP_SIZE, MAP_SIZE, face, detection, person),
  ];
  for (const step of steps) assert.deepEqual(draw(step, ones), draw(step));
});
