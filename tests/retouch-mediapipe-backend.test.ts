import assert from "node:assert/strict";
import { resolve } from "node:path";
import { mock, test } from "node:test";
import { pathToFileURL } from "node:url";

/**
 * MediaPipe's loading handshake, as tasks-vision 1.1.0 does it in a module worker: each task import()s the wasm loader,
 * requires self.ModuleFactory, awaits it, then clears it. import() runs a module once, so only the first evaluation sets
 * the global; this fake loader keeps that property.
 */
const scope = globalThis as { ModuleFactory?: () => Promise<void> };
let detectFace: (source: FakeCanvas) => ReturnType<typeof boxFace>[] = () => [];
const created: string[] = [];
let evaluated = false;
const factory = () => new Promise<void>((done) => setImmediate(done));

async function importLoader(): Promise<{ default: typeof factory }> {
  if (!evaluated) {
    evaluated = true;
    scope.ModuleFactory = factory;
  }
  return { default: factory };
}

function fakeTask(kind: string) {
  return {
    async createFromOptions() {
      await importLoader();
      if (!scope.ModuleFactory) throw new Error("ModuleFactory not set.");
      await scope.ModuleFactory();
      scope.ModuleFactory = undefined;
      created.push(kind);
      return { close() {}, detect: (source: FakeCanvas) => ({ faceLandmarks: detectFace(source) }) };
    },
  };
}

mock.module(pathToFileURL(resolve("ui/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs")).href, {
  namedExports: { FaceLandmarker: fakeTask("face"), PoseLandmarker: fakeTask("pose"), ImageSegmenter: fakeTask("segmentation") },
});
const { createMediapipeBackend } = await import("../ui/src/lib/retouch/mediapipeBackend.ts");

/** A canvas that remembers the region drawn on it, so the fake detector can answer per crop. */
class FakeCanvas {
  drawn: number[] = [];
  constructor(readonly width: number, readonly height: number) {}
  getContext() {
    return {
      drawImage: (_source: unknown, ...args: number[]) => { this.drawn = args; },
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255, 200, 160, 80, 255]) }),
    };
  }
}

class FakeBitmap {}
(globalThis as Record<string, unknown>).ImageBitmap = FakeBitmap;
(globalThis as Record<string, unknown>).OffscreenCanvas = FakeCanvas;

/** 478 points filling a box given in the normalized coordinates of whatever image the fake detector was handed. */
const boxFace = (left: number, top: number, width: number, height: number) =>
  Array.from({ length: 478 }, (_, i) => ({ x: left + (i % 2) * width, y: top + (i % 3 === 0 ? 0 : height), z: 0 }));

const SIZE = { width: 1216, height: 1824 };
const imageOf = () => ({ original: SIZE, input: SIZE, pixels: new FakeBitmap(), close() {} });

// Region scans are wide, face crops are small; the first wide region holds the face, the rest of the frame is empty.
const REGION_FACE = { left: 0.3, top: 0.3, width: 0.1, height: 0.1 };

function regionScanThen(onFaceCrop: () => ReturnType<typeof boxFace>[]): (source: FakeCanvas) => ReturnType<typeof boxFace>[] {
  return (source) => {
    if (!source.drawn?.length) return [];
    const [, , sw] = source.drawn;
    if (sw < SIZE.width * 0.3) return onFaceCrop();
    return sw === SIZE.width * 0.6 ? [boxFace(REGION_FACE.left, REGION_FACE.top, REGION_FACE.width, REGION_FACE.height)] : [];
  };
}

function reset(): void {
  created.length = 0;
  evaluated = false;
  scope.ModuleFactory = undefined;
}

test("a kind first asked for after other models loaded still loads", async () => {
  reset();
  const backend = createMediapipeBackend({ importLoader });
  await backend.warmUp(["pose"], "/retouch/");
  await backend.warmUp(["pose", "segmentation"], "/retouch/");
  await backend.warmUp(["face"], "/retouch/");
  assert.deepEqual(created, ["pose", "segmentation", "face"]);
});

test("every model asked for at once loads", async () => {
  reset();
  const backend = createMediapipeBackend({ importLoader });
  await backend.warmUp(["face", "pose", "segmentation"], "/retouch/");
  assert.deepEqual([...created].sort(), ["face", "pose", "segmentation"]);
});

test("a face only the region scan found is detected again on its own crop and mapped back to the full image", async () => {
  reset();
  detectFace = regionScanThen(() => [boxFace(0.25, 0.25, 0.5, 0.5)]);
  const backend = createMediapipeBackend({ importLoader });
  await backend.warmUp(["face"], "/retouch/");
  const { faces } = await backend.run(imageOf(), ["face"], "/retouch/");
  assert.equal(faces.length, 1);
  assert.equal(faces[0].length, 478);
  // The region (0.2 + 0.6t) puts the face at 0.38..0.44; padded by 0.4 of its size on each side the crop is 0.356..0.464.
  const xs = faces[0].map((p) => p.x), ys = faces[0].map((p) => p.y);
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
  near(Math.min(...xs), 0.356 + 0.25 * 0.108);
  near(Math.max(...xs), 0.356 + 0.75 * 0.108);
  near(Math.min(...ys), 0.356 + 0.25 * 0.108);
  near(Math.max(...ys), 0.356 + 0.75 * 0.108);
});

test("a region-scan face keeps its landmarks when its crop finds no face", async () => {
  reset();
  detectFace = regionScanThen(() => []);
  const backend = createMediapipeBackend({ importLoader });
  await backend.warmUp(["face"], "/retouch/");
  const { faces } = await backend.run(imageOf(), ["face"], "/retouch/");
  assert.equal(faces.length, 1);
  const xs = faces[0].map((p) => p.x);
  const mapped = 0.2 + REGION_FACE.left * 0.6;
  assert.ok(Math.abs(Math.min(...xs) - mapped) < 1e-9);
});
