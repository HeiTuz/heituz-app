import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizedToPixel, resampleMask, scaleToMaxEdge } from "../ui/src/lib/retouch/detectScale.ts";
import { buildDetectionResult } from "../ui/src/lib/retouch/detectResult.ts";
import { MASK_SIZE, SEGMENT_CLASSES, type RawDetection } from "../ui/src/lib/retouch/detectTypes.ts";
import { drawDetectionOverlay } from "../ui/src/lib/retouch/overlayDraw.ts";
import { probeSupport } from "../ui/src/lib/retouch/detectSupport.ts";

test("scaleToMaxEdge keeps images at or under the limit and shrinks the long edge to it", () => {
  assert.deepEqual(scaleToMaxEdge(1024, 768, 2048), { width: 1024, height: 768, scale: 1 });
  assert.deepEqual(scaleToMaxEdge(2048, 2048, 2048), { width: 2048, height: 2048, scale: 1 });
  assert.deepEqual(scaleToMaxEdge(4096, 4096, 2048), { width: 2048, height: 2048, scale: 0.5 });
  assert.deepEqual(scaleToMaxEdge(4096, 2160, 2048), { width: 2048, height: 1080, scale: 0.5 });
  assert.deepEqual(scaleToMaxEdge(1000, 6000, 2048), { width: 341, height: 2048, scale: 2048 / 6000 });
  assert.throws(() => scaleToMaxEdge(0, 10, 2048), RangeError);
  assert.throws(() => scaleToMaxEdge(10, 10, 0), RangeError);
});

test("normalized coordinates from the shrunk input land on the same spot of the original", () => {
  const original = { width: 4000, height: 3000 };
  const input = scaleToMaxEdge(original.width, original.height, 2048);
  const point = { x: 0.25, y: 0.8 };
  const onInput = normalizedToPixel(point, input);
  const onOriginal = normalizedToPixel(point, original);
  assert.ok(Math.abs(onInput.x / input.width - onOriginal.x / original.width) < 1e-9);
  assert.ok(Math.abs(onInput.y / input.height - onOriginal.y / original.height) < 1e-9);
  assert.deepEqual(onOriginal, { x: 1000, y: 2400 });
});

test("resampleMask box-averages down, interpolates up and keeps a same-size mask", () => {
  const src = new Float32Array([0, 1, 1, 0]);
  assert.deepEqual(Array.from(resampleMask(src, 2, 2, 1, 1)), [0.5]);
  assert.deepEqual(Array.from(resampleMask(src, 2, 2, 2, 2)), [0, 1, 1, 0]);
  const up = resampleMask(new Float32Array([0, 1]), 2, 1, 4, 1);
  assert.equal(up.length, 4);
  assert.ok(up[0] <= up[1] && up[1] <= up[2] && up[2] <= up[3]);
  assert.ok(up.every((v) => v >= 0 && v <= 1));
  const flat = new Float32Array(8 * 8).fill(0.25);
  assert.ok(resampleMask(flat, 8, 8, 2, 2).every((v) => v === 0.25));
});

function rawFixture(): RawDetection {
  const face = Array.from({ length: 478 }, (_, i) => ({ x: i / 478, y: 0.5, z: 0 }));
  const pose = Array.from({ length: 33 }, (_, i) => ({ x: 0.5, y: i / 33, z: 0, visibility: 0.9 }));
  const mask = new Float32Array(512 * 512).fill(0.5);
  return {
    faces: [face],
    poses: [pose],
    segmentation: { width: 512, height: 512, classes: SEGMENT_CLASSES.map(() => mask) },
  };
}

test("buildDetectionResult records both sizes and puts every mask class on a 256x256 grid", () => {
  const result = buildDetectionResult({
    imageId: "img-1",
    original: { width: 4096, height: 2048 },
    input: { width: 2048, height: 1024 },
    kinds: ["face", "pose", "segmentation"],
    raw: rawFixture(),
  });
  assert.equal(result.imageId, "img-1");
  assert.deepEqual(result.original, { width: 4096, height: 2048 });
  assert.deepEqual(result.input, { width: 2048, height: 1024 });
  assert.equal(result.faces?.length, 1);
  assert.equal(result.faces?.[0].length, 478);
  assert.equal(result.poses?.[0].length, 33);
  assert.equal(result.segmentation?.width, MASK_SIZE);
  assert.equal(result.segmentation?.height, MASK_SIZE);
  assert.equal(result.segmentation?.classes.length, SEGMENT_CLASSES.length);
  assert.ok(result.segmentation?.classes.every((c) => c.length === MASK_SIZE * MASK_SIZE));
  assert.deepEqual([...result.kinds], ["face", "pose", "segmentation"]);
});

test("kinds that were not asked for stay null instead of looking like 'nothing found'", () => {
  const result = buildDetectionResult({
    imageId: "img-2",
    original: { width: 100, height: 100 },
    input: { width: 100, height: 100 },
    kinds: ["pose"],
    raw: { faces: [], poses: [], segmentation: null },
  });
  assert.equal(result.faces, null);
  assert.equal(result.segmentation, null);
  assert.deepEqual(result.poses, []);
});

test("probeSupport names the first missing capability", () => {
  const full = { worker: true, webAssembly: true, wasmSimd: true, offscreenCanvas: true, webgl2: true, createImageBitmap: true };
  assert.deepEqual(probeSupport(full), { supported: true });
  assert.deepEqual(probeSupport({ ...full, wasmSimd: false }), { supported: false, reason: "wasm-simd" });
  assert.deepEqual(probeSupport({ ...full, webgl2: false }), { supported: false, reason: "webgl2" });
  assert.deepEqual(probeSupport({ ...full, webAssembly: false, wasmSimd: false }), { supported: false, reason: "webassembly" });
  assert.deepEqual(probeSupport({ ...full, worker: false }), { supported: false, reason: "worker" });
  assert.deepEqual(probeSupport({ ...full, offscreenCanvas: false }), { supported: false, reason: "offscreen-canvas" });
  assert.deepEqual(probeSupport({ ...full, createImageBitmap: false }), { supported: false, reason: "image-bitmap" });
});

test("the dev overlay paints one dot per landmark and tints only person cells", () => {
  const result = buildDetectionResult({
    imageId: "o",
    original: { width: 100, height: 100 },
    input: { width: 100, height: 100 },
    kinds: ["face", "pose", "segmentation"],
    raw: rawFixture(),
  });
  const background = result.segmentation!.classes[0];
  background.fill(1);
  background[0] = 0;
  let arcs = 0;
  let rects = 0;
  const ctx = {
    fillStyle: "",
    globalAlpha: 1,
    fillRect: () => { rects++; },
    beginPath: () => {},
    arc: () => { arcs++; },
    fill: () => {},
  };
  drawDetectionOverlay(ctx, result, 200, 200);
  assert.equal(arcs, 478 + 33);
  assert.equal(rects, 1);
});
