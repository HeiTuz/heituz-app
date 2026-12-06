import assert from "node:assert/strict";
import { resolve } from "node:path";
import { mock, test } from "node:test";
import { pathToFileURL } from "node:url";

/**
 * The detector hands faces back in its own scoring order. The backend sorts them left to right before it runs the per-face
 * crop passes, so faces[i] and faceSegmentations[].faceIndex agree and "face 1" is the leftmost person in the photo.
 */
const scope = globalThis as { ModuleFactory?: () => Promise<void> };
const factory = () => new Promise<void>((done) => setImmediate(done));
let detectFace: (source: unknown) => ReturnType<typeof boxFace>[] = () => [];

const maskOf = () => ({ width: 4, height: 4, getAsFloat32Array: () => new Float32Array(16).fill(0.5) });
const fakeTask = (kind: string) => ({
  async createFromOptions() {
    scope.ModuleFactory = factory;
    await scope.ModuleFactory();
    scope.ModuleFactory = undefined;
    if (kind === "segmentation") {
      return { close() {}, segment: () => ({ confidenceMasks: Array.from({ length: 6 }, maskOf), close() {} }) };
    }
    return { close() {}, detect: (source: unknown) => ({ faceLandmarks: detectFace(source) }) };
  },
});

mock.module(pathToFileURL(resolve("ui/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs")).href, {
  namedExports: { FaceLandmarker: fakeTask("face"), PoseLandmarker: fakeTask("pose"), ImageSegmenter: fakeTask("segmentation") },
});
const { createMediapipeBackend } = await import("../ui/src/lib/retouch/mediapipeBackend.ts");

class FakeCanvas {
  constructor(readonly width: number, readonly height: number) {}
  getContext() {
    return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255, 200, 160, 80, 255]) }) };
  }
}
class FakeBitmap {}
(globalThis as Record<string, unknown>).ImageBitmap = FakeBitmap;
(globalThis as Record<string, unknown>).OffscreenCanvas = FakeCanvas;

const boxFace = (left: number, top: number, width: number, height: number) =>
  Array.from({ length: 478 }, (_, i) => ({ x: left + (i % 2) * width, y: top + (i % 3 === 0 ? 0 : height), z: 0 }));
const SIZE = { width: 1600, height: 1200 };
const imageOf = () => ({ original: SIZE, input: SIZE, pixels: new FakeBitmap(), close() {} });
const centerX = (points: { x: number }[]) => points.reduce((sum, p) => sum + p.x, 0) / points.length;

test("faces come back left to right, and each crop pass belongs to the face with the same index", async () => {
  // The detector reports the right-hand face first.
  detectFace = (source) => (source instanceof FakeBitmap ? [boxFace(0.65, 0.3, 0.2, 0.2), boxFace(0.1, 0.35, 0.2, 0.2)] : []);
  const backend = createMediapipeBackend({ importLoader: async () => ({ default: factory }) });
  await backend.warmUp(["face", "segmentation"], "/retouch/");
  const result = await backend.run(imageOf(), ["face", "segmentation"], "/retouch/");
  assert.equal(result.faces.length, 2);
  assert.ok(centerX(result.faces[0]) < centerX(result.faces[1]), "face 1 is the left one");
  const crops = result.faceSegmentations ?? [];
  assert.deepEqual(crops.map((entry) => entry.faceIndex), [0, 1]);
  for (const entry of crops) {
    const cropCenter = entry.crop.left + entry.crop.width / 2;
    assert.ok(Math.abs(cropCenter - centerX(result.faces[entry.faceIndex])) < 0.02, `crop ${entry.faceIndex} is around its own face`);
  }
});

test("without the face kind nothing is sorted or cropped", async () => {
  detectFace = () => [boxFace(0.65, 0.3, 0.2, 0.2)];
  const backend = createMediapipeBackend({ importLoader: async () => ({ default: factory }) });
  await backend.warmUp(["segmentation"], "/retouch/");
  const result = await backend.run(imageOf(), ["segmentation"], "/retouch/");
  assert.deepEqual(result.faces, []);
  assert.equal(result.faceSegmentations, undefined);
});
