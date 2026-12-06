import { FaceLandmarker, ImageSegmenter, PoseLandmarker, type ImageSource, type NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { DecodedImage, DetectorBackend } from "./detectWorkerHandler";
import { RETOUCH_MODEL_FILES, RETOUCH_WASM_FILES } from "./retouchAssets";
import { resampleMask } from "./detectScale";
import { hasFaceDetail, refineFaceDetections, type FaceCrop } from "./faceDetection";
import { DetectorError, MASK_SIZE, SEGMENT_CLASSES, type DetectKind, type FaceSegmentation, type Landmark, type RawDetection, type SegmentationMasks } from "./detectTypes";
import { selectFaceCrops } from "./faceSegmentation";
import { sortFacesLeftToRight } from "./face/order";

// The only module that imports @mediapipe/tasks-vision. It runs inside the detection worker, which the page creates on first use,
// so neither the library nor any model lands in the initial bundle.

const MAX_FACES = 4;

interface Tasks {
  face?: Promise<FaceLandmarker>;
  pose?: Promise<PoseLandmarker>;
  segmentation?: Promise<ImageSegmenter>;
}

interface Fileset {
  wasmLoaderPath: string;
  wasmBinaryPath: string;
}

function toLandmark(point: NormalizedLandmark, withVisibility: boolean): Landmark {
  const landmark: Landmark = { x: point.x, y: point.y, z: point.z };
  if (withVisibility) landmark.visibility = point.visibility;
  return landmark;
}

export interface MediapipeBackendDeps {
  /** import() of the wasm loader module; tests hand in a fake. */
  importLoader?(url: string): Promise<{ default?: unknown }>;
}

export function createMediapipeBackend(deps: MediapipeBackendDeps = {}): DetectorBackend {
  return new MediapipeBackend(deps.importLoader ?? ((url) => import(/* @vite-ignore */ url) as Promise<{ default?: unknown }>));
}

class MediapipeBackend implements DetectorBackend {
  private readonly tasks: Tasks = {};
  /** Task creations run one at a time; see create(). */
  private creating: Promise<unknown> = Promise.resolve();

  constructor(private readonly importLoader: (url: string) => Promise<{ default?: unknown }>) {}

  async warmUp(kinds: DetectKind[], assetBase: string): Promise<void> {
    const fileset = { wasmLoaderPath: assetBase + RETOUCH_WASM_FILES.loader, wasmBinaryPath: assetBase + RETOUCH_WASM_FILES.binary };
    try {
      await Promise.all(kinds.map((kind) => this.load(kind, fileset, assetBase)));
    } catch (error) {
      throw new DetectorError("model-load", `Could not load the detection models: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async run(image: DecodedImage, kinds: DetectKind[]): Promise<RawDetection> {
    const source = image.pixels as ImageSource;
    // Left to right on the photo, before anything below stores a face index: the crop passes (faceIndex) and every later
    // consumer (selected face, skin pack, faceSegmentations) count faces in this order.
    const faces = kinds.includes("face") ? sortFacesLeftToRight(await this.faces(image, source)) : [];
    const poses = kinds.includes("pose") ? (await this.loaded("pose")).detect(source).landmarks.map((pose) => pose.map((p) => toLandmark(p, true))) : [];
    if (!kinds.includes("segmentation")) return { faces, poses, segmentation: null };
    const segmenter = await this.loaded("segmentation");
    const segmentation = readMasks(segmenter, source);
    const faceSegmentations = kinds.includes("face") ? readFaceCrops(segmenter, image, faces) : [];
    return faceSegmentations.length ? { faces, poses, segmentation, faceSegmentations } : { faces, poses, segmentation };
  }

  dispose(): void {
    for (const key of Object.keys(this.tasks) as (keyof Tasks)[]) {
      void this.tasks[key]?.then((task) => task.close(), () => undefined);
      delete this.tasks[key];
    }
  }

  private async faces(image: DecodedImage, source: ImageSource): Promise<Landmark[][]> {
    const task = await this.loaded("face");
    if (source instanceof ImageBitmap && !imageHasDetail(source)) return [];
    const first = task.detect(source).faceLandmarks.map(face => face.map(p => toLandmark(p, false)));
    const bitmap = image.pixels;
    if (!(bitmap instanceof ImageBitmap)) return first;
    const scan = (crop: FaceCrop): Landmark[][] => {
      const width = crop.width * image.input.width, height = crop.height * image.input.height;
      const scale = 768 / Math.max(width, height);
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      const ctx = canvas.getContext("2d");
      if (!ctx) return [];
      ctx.drawImage(bitmap, crop.left * image.input.width, crop.top * image.input.height, width, height, 0, 0, canvas.width, canvas.height);
      if (!imageHasDetail(canvas)) return [];
      return task.detect(canvas).faceLandmarks.map(face => face.map(p => toLandmark(p, false)));
    };
    const faces = refineFaceDetections(first, image.input, scan);
    // A face the full frame missed came from a wide region scan, where it is as small as it was: give it the same close crop.
    return first.length || !faces.length ? faces : refineFaceDetections(faces, image.input, scan);
  }

  // A failed load is forgotten so a later call can retry instead of replaying the same rejection.
  private load(kind: DetectKind, fileset: Fileset, assetBase: string): Promise<unknown> {
    const existing = this.tasks[kind];
    if (existing) return existing;
    const created = this.creating.then(() => this.create(kind, fileset, assetBase));
    this.creating = created.catch(() => undefined);
    (this.tasks as Record<DetectKind, Promise<unknown>>)[kind] = created;
    created.catch(() => { delete this.tasks[kind]; });
    return created;
  }

  // tasks-vision imports the loader, takes self.ModuleFactory from it and clears it. In a module worker import() runs the
  // loader only once, so a task created later (a kind first asked for after others) would find it unset. It is put back
  // from the loader's export before each creation, and creations do not overlap so none clears it under another.
  private async create(kind: DetectKind, fileset: Fileset, assetBase: string): Promise<FaceLandmarker | PoseLandmarker | ImageSegmenter> {
    const loader = await this.importLoader(fileset.wasmLoaderPath);
    (globalThis as { ModuleFactory?: unknown }).ModuleFactory = loader.default;
    const baseOptions = { modelAssetPath: assetBase + RETOUCH_MODEL_FILES[kind] };
    switch (kind) {
      case "face":
        return FaceLandmarker.createFromOptions(fileset, { baseOptions, runningMode: "IMAGE", numFaces: MAX_FACES });
      case "pose":
        return PoseLandmarker.createFromOptions(fileset, { baseOptions, runningMode: "IMAGE", numPoses: 1 });
      case "segmentation":
        return ImageSegmenter.createFromOptions(fileset, { baseOptions, runningMode: "IMAGE", outputConfidenceMasks: true, outputCategoryMask: false });
    }
  }

  private async loaded<K extends keyof Tasks>(kind: K): Promise<Awaited<NonNullable<Tasks[K]>>> {
    const task = this.tasks[kind];
    if (!task) throw new DetectorError("detect", `The ${kind} model was not loaded before detection.`);
    return (await task) as Awaited<NonNullable<Tasks[K]>>;
  }
}

function imageHasDetail(source: ImageBitmap | OffscreenCanvas): boolean {
  const sample = new OffscreenCanvas(32, 32), ctx = sample.getContext("2d");
  if (!ctx) return true;
  ctx.drawImage(source, 0, 0, 32, 32);
  return hasFaceDetail(ctx.getImageData(0, 0, 32, 32).data);
}

/** Longest side of a face crop drawn for the segmenter; the model itself works at 256, so more pixels only cost memory. */
const FACE_CROP_MAX_PX = 512;

// Small faces get the model run again on a square crop drawn straight onto an OffscreenCanvas (no ROI option), so the
// face covers more of the model's 256 input than it does in the full frame.
function readFaceCrops(segmenter: ImageSegmenter, image: DecodedImage, faces: Landmark[][]): FaceSegmentation[] {
  const bitmap = image.pixels;
  if (!(bitmap instanceof ImageBitmap)) return [];
  return selectFaceCrops(faces, image.input, MAX_FACES).flatMap(({ faceIndex, crop }) => {
    const sx = crop.left * image.input.width, sy = crop.top * image.input.height;
    const sw = crop.width * image.input.width, sh = crop.height * image.input.height;
    const side = Math.max(1, Math.min(FACE_CROP_MAX_PX, Math.round(Math.max(sw, sh))));
    const canvas = new OffscreenCanvas(side, side), ctx = canvas.getContext("2d");
    if (!ctx) return [];
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, side, side);
    return [{ faceIndex, crop, masks: readMasks(segmenter, canvas) }];
  });
}

// confidenceMasks come back at the model input resolution (up to 2048x1536 here, about 12.6MB per class), so they are brought
// down to MASK_SIZE straight from the result's own buffers, before result.close(), and no full-size copy is kept.
function readMasks(segmenter: ImageSegmenter, source: ImageSource): SegmentationMasks {
  const result = segmenter.segment(source);
  try {
    const masks = result.confidenceMasks ?? [];
    if (masks.length !== SEGMENT_CLASSES.length) {
      throw new DetectorError("detect", `Expected ${SEGMENT_CLASSES.length} segmentation classes, got ${masks.length}.`);
    }
    const classes = masks.map((mask) => resampleMask(mask.getAsFloat32Array(), mask.width, mask.height, MASK_SIZE, MASK_SIZE));
    return { width: MASK_SIZE, height: MASK_SIZE, classes };
  } finally {
    result.close();
  }
}
