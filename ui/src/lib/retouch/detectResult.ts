import { resampleMask } from "./detectScale";
import {
  MASK_SIZE,
  type DetectionResult,
  type DetectKind,
  type FaceSegmentation,
  type RawDetection,
  type SegmentationMasks,
  type Size,
} from "./detectTypes";

export interface BuildResultInput {
  imageId: string;
  original: Size;
  input: Size;
  kinds: DetectKind[];
  raw: RawDetection;
}

/** Landmarks are already normalized by MediaPipe, so they pass through; masks are brought to the fixed 256x256 grid. */
export function buildDetectionResult({ imageId, original, input, kinds, raw }: BuildResultInput): DetectionResult {
  return {
    imageId,
    original: { ...original },
    input: { ...input },
    kinds: [...kinds],
    faces: kinds.includes("face") ? raw.faces : null,
    poses: kinds.includes("pose") ? raw.poses : null,
    segmentation: kinds.includes("segmentation") && raw.segmentation ? toMaskGrid(raw.segmentation) : null,
    ...faceCrops(kinds, raw),
  };
}

/** Crop masks only exist next to a global map and their faces; otherwise the key stays absent so older results compare equal. */
function faceCrops(kinds: DetectKind[], raw: RawDetection): { faceSegmentations?: FaceSegmentation[] } {
  const crops = raw.faceSegmentations;
  if (!crops?.length || !kinds.includes("face") || !kinds.includes("segmentation") || !raw.segmentation) return {};
  return { faceSegmentations: crops.map((item) => ({ faceIndex: item.faceIndex, crop: { ...item.crop }, masks: toMaskGrid(item.masks) })) };
}

function toMaskGrid(masks: SegmentationMasks): SegmentationMasks {
  return {
    width: MASK_SIZE,
    height: MASK_SIZE,
    classes: masks.classes.map((map) => resampleMask(map, masks.width, masks.height, MASK_SIZE, MASK_SIZE)),
  };
}

/** Buffers worth transferring (not copying) when a result is posted between threads. */
export function resultTransferList(result: DetectionResult): ArrayBuffer[] {
  const maps = [...(result.segmentation?.classes ?? []), ...(result.faceSegmentations ?? []).flatMap((item) => item.masks.classes)];
  return [...new Set(maps.map((map) => map.buffer as ArrayBuffer))];
}

/**
 * Freezes the structure of a result that is shared between callers (landmarks, arrays, containers). The Float32Array mask
 * contents cannot be frozen by the language, so callers must treat them as read-only too.
 */
export function freezeResult(result: DetectionResult): DetectionResult {
  for (const people of [result.faces, result.poses]) {
    for (const person of people ?? []) {
      for (const landmark of person) Object.freeze(landmark);
      Object.freeze(person);
    }
    if (people) Object.freeze(people);
  }
  if (result.segmentation) {
    Object.freeze(result.segmentation.classes);
    Object.freeze(result.segmentation);
  }
  if (result.faceSegmentations) {
    for (const item of result.faceSegmentations) {
      Object.freeze(item.crop);
      Object.freeze(item.masks.classes);
      Object.freeze(item.masks);
      Object.freeze(item);
    }
    Object.freeze(result.faceSegmentations);
  }
  Object.freeze(result.original);
  Object.freeze(result.input);
  Object.freeze(result.kinds);
  return Object.freeze(result);
}
