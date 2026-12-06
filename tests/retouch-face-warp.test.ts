import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyFaceWarp, DEFAULT_FACE, faceMaskWeight, warpHandle } from "../ui/src/lib/retouch/faceWarp.ts";
import { normalizeFace } from "../ui/src/lib/retouch/faceKeys.ts";
import type { DetectionResult, Landmark, SegmentationMasks } from "../ui/src/lib/retouch/detectTypes.ts";
import { composeWarp } from "../ui/src/lib/retouch/warpMap.ts";

function maskAt(width: number, height: number, faceAt: (x: number, y: number) => boolean): SegmentationMasks {
  const classes = Array.from({ length: 6 }, () => new Float32Array(width * height));
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const face = faceAt(x / width, y / height);
    classes[face ? 3 : 0][y * width + x] = 1;
  }
  return { width, height, classes };
}

function faceAt(center: number): Landmark[] {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: center, y: 0.5, z: 0 }));
  points[234] = { x: center - 0.13, y: 0.48, z: 0 };
  points[454] = { x: center + 0.13, y: 0.48, z: 0 };
  points[10] = { x: center, y: 0.34, z: 0 };
  points[152] = { x: center, y: 0.66, z: 0 };
  return points;
}

function detection(faces: Landmark[][], mask: SegmentationMasks): DetectionResult {
  return {
    imageId: "v1", original: { width: 1024, height: 1024 }, input: { width: 1024, height: 1024 },
    kinds: ["face", "segmentation"], faces, poses: null, segmentation: mask,
  };
}

it("uses a flat rim and never folds a maximum translation handle", () => {
  const handle = { x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, dx: 0.08, dy: 0, scale: 0, confidence: 1 };
  assert.deepEqual(warpHandle(0.7, 0.5, handle), [0.7, 0.5]);
  let previous = -1;
  for (let i = 0; i <= 1000; i += 1) {
    const x = 0.3 + i * 0.0004;
    const mapped = warpHandle(x, 0.5, handle)[0];
    assert.ok(mapped > previous, `fold at ${i}`);
    previous = mapped;
  }
  const near = warpHandle(0.6999, 0.5, handle)[0];
  assert.ok(Math.abs(near - 0.6999) < 0.000001);
});

it("leaves high-confidence background and body skin untouched", () => {
  const mask = maskAt(32, 32, (x, y) => x > 0.3 && x < 0.7 && y > 0.3 && y < 0.7);
  assert.equal(faceMaskWeight(mask, 0.1, 0.5), 0);
  assert.ok(faceMaskWeight(mask, 0.5, 0.5) > 0.99);
  const data = new Float32Array([0.1, 0.5, 0.37, 0.48]);
  const originalBackground = data.slice(0, 2);
  applyFaceWarp(data, 2, 1, normalizeFace({ width: 50 }), detection([faceAt(0.5)], mask));
  assert.deepEqual(data.slice(0, 2), originalBackground);
  assert.notEqual(data[2], 0.37);
});

it("edits only the selected face when two faces are present", () => {
  const mask = maskAt(64, 64, (x, y) => (Math.abs(x - 0.25) < 0.16 || Math.abs(x - 0.75) < 0.16) && Math.abs(y - 0.5) < 0.2);
  const data = new Float32Array([0.12, 0.48, 0.62, 0.48]);
  const otherFace = data.slice(0, 2);
  applyFaceWarp(data, 2, 1, normalizeFace({ selected: 1, width: 40 }), detection([faceAt(0.25), faceAt(0.75)], mask));
  assert.deepEqual(data.slice(0, 2), otherFace);
  assert.notEqual(data[2], 0.62);
});

it("reduces mouth displacement when a visible hand covers its landmarks", () => {
  const points = faceAt(0.5);
  points[61] = { x: 0.47, y: 0.52, z: 0 };
  points[291] = { x: 0.53, y: 0.52, z: 0 };
  const result = detection([points], maskAt(64, 64, () => true));
  const clear = new Float32Array([0.47, 0.52]);
  const covered = clear.slice();
  const settings = normalizeFace({ mouth: 50 });
  applyFaceWarp(clear, 1, 1, settings, result);
  const pose: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  pose[15] = { x: 0.47, y: 0.52, z: 0, visibility: 1 };
  applyFaceWarp(covered, 1, 1, settings, { ...result, poses: [pose] });
  const source = new Float32Array([0.47])[0];
  assert.ok(Math.abs(covered[0] - source) < Math.abs(clear[0] - source) * 0.2);
});

it("shares one displacement texture for body and face edits", () => {
  const points = faceAt(0.5);
  points[61] = { x: 0.47, y: 0.52, z: 0 };
  points[291] = { x: 0.53, y: 0.52, z: 0 };
  const result = detection([points], maskAt(64, 64, () => true));
  const face = normalizeFace({ mouth: 50 });
  const body = { ...DEFAULT_BODY, torso: 0.2 };
  const faceOnly = composeWarp(DEFAULT_BODY, face, result);
  const bodyOnly = composeWarp(body, DEFAULT_FACE, null);
  const combined = composeWarp(body, face, result);
  assert.ok(faceOnly && bodyOnly && combined);
  const offset = (Math.round(0.52 * faceOnly.height) * faceOnly.width + Math.round(0.47 * faceOnly.width)) * 2;
  assert.notEqual(faceOnly.data[offset], bodyOnly.data[offset]);
  let mapped = 0, distance = Infinity;
  for (let i = 0; i < bodyOnly.data.length; i += 2) {
    const next = Math.hypot(bodyOnly.data[i] - 0.47, bodyOnly.data[i + 1] - 0.52);
    if (next < distance) { mapped = i; distance = next; }
  }
  assert.ok(distance < 2 / bodyOnly.width, "probe the mouth after the body transform");
  assert.notEqual(combined.data[mapped], bodyOnly.data[mapped]);
  assert.equal(combined.heightScale, bodyOnly.heightScale);
});
