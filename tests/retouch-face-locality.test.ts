import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFaceHandles } from "../ui/src/lib/retouch/face/registry.ts";
import { composeHandles, type Handle } from "../ui/src/lib/retouch/face/handle.ts";
import { faceWith, realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

test("mouth size leaves the nose tip and eye landmarks fixed", () => {
  const handles = buildFaceHandles(faceWith({ mouthSize: 100 }), realLandmarks, realDetection());
  for (const index of [1, 4, 33, 263]) {
    const p = realLandmarks[index];
    assert.deepEqual(composeHandles(p.x, p.y, handles), [p.x, p.y], `unrelated landmark ${index}`);
  }
});

test("eye size leaves the brow landmarks fixed", () => {
  const handles = buildFaceHandles(faceWith({ eyeSize: 100 }), realLandmarks, realDetection());
  for (const index of [105, 334, 70, 300]) {
    const p = realLandmarks[index];
    assert.deepEqual(composeHandles(p.x, p.y, handles), [p.x, p.y], `unrelated brow ${index}`);
  }
});

test("nose shift does not add the same translation four times in overlapping handles", () => {
  const detection = realDetection();
  const handles = buildFaceHandles(faceWith({ noseShift: 100 }), realLandmarks, detection);
  const p = realLandmarks[1];
  const [x, y] = composeHandles(p.x, p.y, handles);
  const shift = Math.hypot((x - p.x) * detection.original.width, (y - p.y) * detection.original.height);
  const largest = Math.max(...handles.map(h => Math.hypot(h.dx * detection.original.width, h.dy * detection.original.height)));
  assert.ok(shift <= largest + 1e-8, `${shift} exceeds intended ${largest}`);
});

test("feature motion follows the tilted face axis rather than the screen axis", () => {
  const detection = realDetection(), { width: W, height: H } = detection.original;
  const angle = Math.PI / 6, c = Math.cos(angle), s = Math.sin(angle);
  const points = realLandmarks.map(p => ({ ...p, x: 0.5 + ((p.x - 0.5) * W * c - (p.y - 0.5) * H * s) / W,
    y: 0.5 + ((p.x - 0.5) * W * s + (p.y - 0.5) * H * c) / H }));
  const handles = buildFaceHandles(faceWith({ noseShift: 100 }), points, { ...detection, faces: [points], segmentation: null });
  const left = { x: (points[33].x + points[133].x) / 2, y: (points[33].y + points[133].y) / 2 };
  const right = { x: (points[263].x + points[362].x) / 2, y: (points[263].y + points[362].y) / 2 };
  const axis = { x: (right.x - left.x) * W, y: (right.y - left.y) * H };
  const point = points[1], [x, y] = composeHandles(point.x, point.y, handles);
  const motion = { x: (point.x - x) * W, y: (point.y - y) * H };
  assert.ok(Math.hypot(motion.x, motion.y) > 0);
  assert.ok(Math.abs(motion.x * axis.y - motion.y * axis.x) < 1e-6);
  assert.ok(motion.y > 0);
});

test("local feature handles leave overlapping hair fixed while contour handles can move hair", () => {
  const classes = Array.from({ length: 6 }, () => new Float32Array(16 * 16));
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) classes[x >= 9 ? 1 : 3][y * 16 + x] = 1;
  const base: Handle = { x: 0.5, y: 0.5, rx: 0.3, ry: 0.3, dx: 0.03, dy: 0, scale: 0, confidence: 1 };
  const local = { ...base, group: "eyePosition", skinMask: { width: 16, height: 16, classes } };
  assert.deepEqual(composeHandles(0.65, 0.5, [local]), [0.65, 0.5]);
  assert.notEqual(composeHandles(0.65, 0.5, [base])[0], 0.65);
  assert.notEqual(composeHandles(0.5, 0.5, [local])[0], 0.5);
});
