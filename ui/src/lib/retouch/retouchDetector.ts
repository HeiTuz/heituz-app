import { createDetectorClient, type RetouchDetector, type WorkerLike } from "./detectorClient";

// The detector the retouch tools share. The worker starts on the first call, not on import.
// `new Worker(new URL(...), { type: "module" })` is the literal form Vite recognizes and bundles as its own chunk.

let shared: RetouchDetector | null = null;

export function getRetouchDetector(): RetouchDetector {
  shared ??= createDetectorClient({
    createWorker: () => new Worker(new URL("./detect.worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike,
    assetBase: `${import.meta.env.BASE_URL}retouch/`,
  });
  return shared;
}

/** Stops the shared worker and frees the models. The next getRetouchDetector() starts a fresh one. */
export function disposeRetouchDetector(): void {
  shared?.dispose();
  shared = null;
}

export type { RetouchDetector, DetectRequest } from "./detectorClient";
export { DetectorError } from "./detectTypes";
export type { DetectionResult, DetectKind, DetectErrorKind, Landmark, SegmentationMasks } from "./detectTypes";
export { SEGMENT_CLASSES, FACE_LANDMARK_COUNT, POSE_LANDMARK_COUNT, MASK_SIZE } from "./detectTypes";
