import { relaxFolds } from "./face/foldGuard";
import { applyHeadContourWarp } from "./face/headContourMesh";
import { applyRigidFeatures } from "./face/rigidFeatures";
import type { DetectionResult, SegmentationMasks } from "./detectTypes";
import { faceActive, faceWidthReference, type FaceAdjustment } from "./faceKeys";
import { composeHandles, type Handle } from "./face/handle";
import { buildFaceHandles } from "./face/registry";
import { buildMotionWeights, buildWeights, sampleWeight } from "./face/weights";
import { applyFaceSizeWarp } from "./face/faceSizeMesh";
import { applyContourRule } from "./face/referenceContourRule";
import { applyFeatureBlobs } from "./face/featureBlobs";
import { topologyOf } from "./face/topology";

export { DEFAULT_FACE, faceActive, type FaceAdjustment } from "./faceKeys";
export { shiftHandle, warpHandle, type Handle } from "./face/handle";
export { faceMaskWeight } from "./face/mask";
export { FACE_SUPPORTED_KEYS } from "./face/registry";

/** Face widths the person support is dilated by, so silhouette moves still reach the background beside the head. */
const PERSON_REACH = 0.08;
/** Face widths around a visible wrist or finger joint where bodySkin counts as a hand when it lies outside the face outline. */
const HAND_REACH = 0.45;

/**
 * Writes the face displacement into a backward map (normalized x, y per pixel); data is changed in place.
 * Returns the fold-relaxation gain (face/foldGuard.ts): 1 when the face edit went in at full strength or there was
 * nothing to draw, below 1 when it was eased to stop the map from folding, 0 when none of it could be kept.
 */
export function applyFaceWarp(
  data: Float32Array,
  width: number,
  height: number,
  options: FaceAdjustment,
  detection: DetectionResult | null,
): number {
  const points = detection?.faces?.[options.selected];
  const mask = detection?.segmentation;
  if (!detection || !points || !mask || !faceActive(options)) return 1;
  const before = data.slice();
  const topo = topologyOf(detection);
  const [wa, wb] = topo.widthEnds.map((index) => points[index]);
  const reach = PERSON_REACH * Math.hypot((wb.x - wa.x) * detection.original.width, (wb.y - wa.y) * detection.original.height);
  // Wrist 15/16, pinky 17/18, index 19/20: a hand outside the face outline still counts within HAND_REACH face widths of a visible joint.
  const hands = (detection.poses ?? []).flatMap((pose) => [15, 16, 17, 18, 19, 20].map((i) => pose[i]).filter((q) => q && (q.visibility ?? 0) > 0.5));
  const fwPx = Math.hypot((wb.x - wa.x) * detection.original.width, (wb.y - wa.y) * detection.original.height);
  const person = buildMotionWeights(mask, { x: reach / detection.original.width, y: reach / detection.original.height }, topo.faceOval.map((i) => points[i]),
    hands, { x: HAND_REACH * fwPx / detection.original.width, y: HAND_REACH * fwPx / detection.original.height });
  if ((options.faceSizeVersion ?? 1) >= 2) applyFaceSizeWarp(data, width, height, options, detection);
  if (topo.referenceTables) {
    applyContourRule(data, width, height, options, detection, topo, person);
    applyFeatureBlobs(data, width, height, options, detection, person);
  }
  const handles = buildFaceHandles(options, points, detection);
  const head = handles.filter((handle) => handle.maskKind === undefined);
  const resized = handles.filter((handle) => handle.maskKind === "head" && handle.group !== "headZoom");
  const zoom = handles.filter((handle) => handle.maskKind === "head" && handle.group === "headZoom");
  const skin = handles.filter((handle) => handle.maskKind === "skin");
  const skinGroups = [...new Set(skin.map((handle) => handle.group))].map((key) => skin.filter((handle) => handle.group === key));
  const reference = faceWidthReference(options);
  const referenceHead = reference ? buildFaceHandles(reference, points, detection).filter((handle) => handle.maskKind === undefined) : undefined;
  applyHandleGroup(data, width, height, head, mask, referenceHead);
  for (const group of [resized, zoom, ...skinGroups]) applyHandleGroup(data, width, height, group, mask);
  if (options.rigidFeatureVersion === 1) applyRigidFeatures(data, width, height, options, detection, person);
  if (options.headZoomVersion === 2) applyHeadContourWarp(data, width, height, options, detection);
  return relaxFolds(data, before, width, height);
}

function retainWeightedHandles(actual: Handle[], weighted: Handle[]): Handle[] {
  const byControl = new Map(weighted.map((handle) => [handle.controlId, handle]));
  return actual.map((handle) => {
    const retained = byControl.get(handle.controlId);
    if (!retained) throw new Error("retouch_face_width_reference_missing_control");
    return retained;
  });
}

function applyHandleGroup(data: Float32Array, width: number, height: number, handles: Handle[], mask: SegmentationMasks, reference?: Handle[]): void {
  if (!handles.length) return;
  const basis = reference ?? handles;
  const left = Math.min(...basis.map((handle) => handle.x - handle.rx));
  const right = Math.max(...basis.map((handle) => handle.x + handle.rx));
  const top = Math.min(...basis.map((handle) => handle.y - handle.ry));
  const bottom = Math.max(...basis.map((handle) => handle.y + handle.ry));
  const { grid, handles: weighted } = buildWeights(mask, basis, [left, right, top, bottom]);
  const tamed = reference ? retainWeightedHandles(handles, weighted) : weighted;
  for (let i = 0; i < width * height; i += 1) {
    const offset = i * 2;
    const x = data[offset];
    const y = data[offset + 1];
    if (x < left || x > right || y < top || y > bottom) continue;
    const weight = sampleWeight(grid, x, y);
    if (weight === 0) continue;
    const [sourceX, sourceY] = composeHandles(x, y, tamed);
    data[offset] = Math.max(0, Math.min(1, x + (sourceX - x) * weight));
    data[offset + 1] = Math.max(0, Math.min(1, y + (sourceY - y) * weight));
  }
}
