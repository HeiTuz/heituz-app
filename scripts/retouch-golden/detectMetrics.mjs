// Pure metric helpers of compareDetect.mjs (plan heituz-mobile-m1-engine-plan-20261126.md 6.3, 6.4). Every function reads
// decoded DetectionResults only, does no I/O and no gating: it measures and reports, compareDetect.mjs applies thresholds.
// Coordinates are normalized 0..1 over the image (detectTypes.ts); SEGMENT_CLASSES is background, hair, bodySkin, faceSkin,
// clothes, others, so the person classes are the middle four.

export const PERSON_CLASSES = [1, 2, 3, 4];
/** The face-width landmarks, the same pair face/context.ts and face/portrait.ts use. */
export const FACE_WIDTH_ENDS = [234, 454];

/**
 * Landmark, visibility and mask values must all be finite; a pose visibility may be undefined (the .detect.bin NaN that
 * decodeDetection maps back to undefined). Returns the issue list plus per-section cleanliness flags for the sections that
 * must not compute metrics over NaN.
 */
export function finiteIssues(result) {
  const list = [];
  (result.faces ?? []).forEach((face, faceIndex) => face.forEach((point, index) => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) list.push(`face ${faceIndex} landmark ${index} is not finite`);
  }));
  (result.poses ?? []).forEach((pose, poseIndex) => pose.forEach((point, index) => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) list.push(`pose ${poseIndex} landmark ${index} is not finite`);
    if (point.visibility !== undefined && !Number.isFinite(point.visibility)) list.push(`pose ${poseIndex} landmark ${index} visibility is not finite`);
  }));
  let cleanMasks = true;
  const scanMask = (mask, name) => mask.classes.forEach((plane, classIndex) => {
    for (let i = 0; i < plane.length; i += 1) {
      if (!Number.isFinite(plane[i])) { list.push(`${name} class ${classIndex} has a non-finite value at ${i}`); cleanMasks = false; break; }
    }
  });
  if (result.segmentation) scanMask(result.segmentation, "segmentation");
  (result.faceSegmentations ?? []).forEach((crop, index) => scanMask(crop.masks, `faceSegmentation ${index}`));
  const cleanFaces = (result.faces ?? []).every((face) => face.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
  const cleanPoses = (result.poses ?? []).every((pose) => pose.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)
    && (point.visibility === undefined || Number.isFinite(point.visibility))));
  return { list, cleanFaces, cleanPoses, cleanMasks };
}

/** Face width in normalized coordinates: the distance of landmarks 234 and 454. NaN when an end is missing or non-finite. */
export function faceWidth(face, width = 1, height = 1) {
  const [a, b] = FACE_WIDTH_ENDS.map((index) => face[index] ?? null);
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return NaN;
  return Math.hypot((b.x - a.x) * width, (b.y - a.y) * height);
}

/** Mean and max Euclidean landmark error in normalized image coordinates. Both faces must have the same finite landmarks. */
export function landmarkError(baseFace, candFace, width = 1, height = 1) {
  let sum = 0, max = 0;
  for (let i = 0; i < baseFace.length; i += 1) {
    const distance = Math.hypot((candFace[i].x - baseFace[i].x) * width, (candFace[i].y - baseFace[i].y) * height);
    sum += distance;
    if (distance > max) max = distance;
  }
  return { mean: sum / baseFace.length, max };
}

/**
 * Pose metrics (plan 6.4): mean landmark error in normalized coordinates and, when a face width
 * is available, the same error relative to it. Visibility is compared as recorded: presence mismatch count and the largest
 * absolute difference over pairs where both sides have a visibility.
 */
export function poseMetrics(basePoses, candPoses, relFaceWidth) {
  let sum = 0, count = 0, maxVisibilityDiff = 0, presenceMismatch = 0;
  const pairs = Math.min(basePoses.length, candPoses.length);
  for (let p = 0; p < pairs; p += 1) {
    const base = basePoses[p], cand = candPoses[p];
    for (let i = 0; i < Math.min(base.length, cand.length); i += 1) {
      if ([base[i].x, base[i].y, cand[i].x, cand[i].y].every(Number.isFinite)) {
        sum += Math.hypot(cand[i].x - base[i].x, cand[i].y - base[i].y);
        count += 1;
      }
      const hasVisibility = [base[i].visibility !== undefined, cand[i].visibility !== undefined];
      if (hasVisibility[0] !== hasVisibility[1]) presenceMismatch += 1;
      else if (hasVisibility[0]) maxVisibilityDiff = Math.max(maxVisibilityDiff, Math.abs(base[i].visibility - cand[i].visibility));
    }
  }
  const meanError = count ? sum / count : null;
  return {
    meanError,
    meanErrorRelFaceWidth: meanError !== null && relFaceWidth !== null && Number.isFinite(relFaceWidth) && relFaceWidth > 0 ? meanError / relFaceWidth : null,
    maxVisibilityDiff,
    visibilityPresenceMismatch: presenceMismatch,
  };
}

/**
 * Argmax match rate and person-class (hair, body skin, face skin, clothes) union IoU of two equal-sized class masks.
 * Returns null when the sizes differ (compareDetect.mjs reports that). Equal person sets with no person pixel rate 1.
 */
export function maskStats(baseMask, candMask) {
  if (candMask.width !== baseMask.width || candMask.height !== baseMask.height) return null;
  const total = baseMask.width * baseMask.height;
  const planes = [baseMask, candMask].map((mask) => mask.classes);
  let matches = 0, union = 0, intersection = 0;
  for (let i = 0; i < total; i += 1) {
    const argmaxes = planes.map((classes) => {
      let best = 0, value = classes[0][i];
      for (let c = 1; c < classes.length; c += 1) if (classes[c][i] > value) { best = c; value = classes[c][i]; }
      return best;
    });
    if (argmaxes[0] === argmaxes[1]) matches += 1;
    const isPerson = argmaxes.map((argmax) => PERSON_CLASSES.includes(argmax));
    if (isPerson[0] || isPerson[1]) union += 1;
    if (isPerson[0] && isPerson[1]) intersection += 1;
  }
  return { argmaxMatchRate: matches / total, personIoU: union ? intersection / union : 1 };
}
