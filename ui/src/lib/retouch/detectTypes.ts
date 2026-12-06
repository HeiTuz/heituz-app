// Shared types of the retouch detector.
// Everything here is plain data so it crosses the worker boundary by structured clone.

import { MEDIAPIPE_478 } from "./face/topology";

export const FACE_LANDMARK_COUNT = MEDIAPIPE_478.pointCount;
export const POSE_LANDMARK_COUNT = 33;
/** Side of the square probability maps returned to callers. SelfieMulticlass is a 256x256 model. */
export const MASK_SIZE = 256;
/** Longest side of the image handed to the models. Coordinates stay normalized, so callers never see this size matter. */
export const DEFAULT_MAX_EDGE = 2048;
export const DEFAULT_CACHE_SIZE = 4;
/** Largest image file the worker will read from a URL or accept as a blob. Keeps a hostile or huge source from exhausting worker memory. */
export const DEFAULT_MAX_SOURCE_BYTES = 64 * 1024 * 1024;
/** How long dispose() waits for the worker to acknowledge before terminating it anyway. */
export const DEFAULT_DISPOSE_GRACE_MS = 1000;

export type DetectKind = "face" | "pose" | "segmentation";
export const ALL_KINDS: readonly DetectKind[] = ["face", "pose", "segmentation"];

/** SelfieMulticlass class order (MediaPipe docs): index into `SegmentationMasks.classes`. */
export const SEGMENT_CLASSES = ["background", "hair", "bodySkin", "faceSkin", "clothes", "others"] as const;
export type SegmentClass = (typeof SEGMENT_CLASSES)[number];

/** x and y are 0..1 over the image (x right, y down); z is MediaPipe's relative depth, only meaningful within one face or pose. */
export interface Landmark {
  x: number;
  y: number;
  z: number;
  /** Pose only: 0..1 chance the point is visible in the image. */
  visibility?: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface SegmentationMasks extends Size {
  /** One width*height row-major Float32Array of 0..1 confidences per entry of SEGMENT_CLASSES. */
  classes: Float32Array[];
}

/** A normalized (0..1 over the model input) rectangle of the image. */
export interface FaceCropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** SelfieMulticlass run again on a square crop around one small face. `masks` covers `crop`, not the whole image. */
export interface FaceSegmentation {
  /** Index into `faces` of the face this crop belongs to. */
  faceIndex: number;
  crop: FaceCropRect;
  masks: SegmentationMasks;
}

/** What a backend returns for one image, before sizes are attached. Masks may be at any resolution. */
export interface RawDetection {
  faces: Landmark[][];
  poses: Landmark[][];
  segmentation: SegmentationMasks | null;
  /** Optional crop passes for small faces; absent when no face needed one. */
  faceSegmentations?: FaceSegmentation[];
}

export interface DetectionResult {
  imageId: string;
  /** Natural size of the source image. */
  original: Size;
  /** Size actually fed to the models (long side <= the configured limit). */
  input: Size;
  /** The kinds this result covers. A kind that was not requested is null below, never an empty list. */
  kinds: DetectKind[];
  /** 478 landmarks per detected face, null when faces were not requested, [] when none were found. */
  faces: Landmark[][] | null;
  /** 33 landmarks per detected person (the app uses the first), same null/[] meaning. */
  poses: Landmark[][] | null;
  /** 256x256 confidence maps, null when not requested. All-zero person maps mean nobody was found. */
  segmentation: SegmentationMasks | null;
  /** Per-face crop masks for small faces (at most four, 256x256 each); the key is absent when there are none. */
  faceSegmentations?: FaceSegmentation[];
}

export type DetectErrorKind =
  | "unsupported" // browser lacks Worker, WebAssembly SIMD, OffscreenCanvas or WebGL2
  | "model-load" // a model or wasm file could not be fetched or parsed
  | "decode" // the image could not be decoded
  | "detect" // the models threw while running
  | "worker" // the worker script crashed
  | "disposed"; // the detector was disposed while the call was waiting or before it was made

export class DetectorError extends Error {
  readonly kind: DetectErrorKind;

  constructor(kind: DetectErrorKind, message: string) {
    super(message);
    this.name = "DetectorError";
    this.kind = kind;
  }
}

export interface SupportEnv {
  worker: boolean;
  webAssembly: boolean;
  wasmSimd: boolean;
  offscreenCanvas: boolean;
  webgl2: boolean;
  createImageBitmap: boolean;
}

export type SupportReason = "worker" | "webassembly" | "wasm-simd" | "offscreen-canvas" | "webgl2" | "image-bitmap";
export type SupportProbe = { supported: true } | { supported: false; reason: SupportReason };

/** What a caller hands over: a blob/file, or a same-origin URL (including blob: and data: URLs). */
export type DetectSource = Blob | string;
