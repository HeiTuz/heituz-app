import { FACE_KEYS, RIGID_FEATURE_KEYS, faceValue, faceGeometryVersion, type FaceAdjustment, type FaceKey, type PairedGeometryKey } from "../faceKeys";
import type { DetectionResult, Landmark } from "../detectTypes";
import type { Builder } from "./builders";
import { BROW_BUILDERS } from "./brows";
import { createFaceCtx, type FaceCtx } from "./context";
import { EYE_BUILDERS, fullEyeSize } from "./eyes";
import type { Handle } from "./handle";
import { MOUTH_BUILDERS } from "./mouth";
import { NOSE_BUILDERS } from "./nose";
import { SHAPE_BUILDERS } from "./shape";
import { SYMMETRY_BUILDERS } from "./symmetry";
import { localizeFeature, protectFacialFeatures } from "./locality";
import { PORTRAIT_BUILDERS } from "./portrait";
import { portraitProtection } from "./portraitProtection";
import { faceWidthContour } from "./faceWidthContour";
import { usesContourRule } from "./referenceContourRule";
import { featureInput } from "./referenceFeatureGains";
import { usesFeatureBlobs } from "./featureBlobs";

const BUILDERS: Partial<Record<FaceKey, Builder>> = {
  ...SHAPE_BUILDERS, ...BROW_BUILDERS, ...EYE_BUILDERS, ...NOSE_BUILDERS, ...MOUTH_BUILDERS, ...SYMMETRY_BUILDERS, ...PORTRAIT_BUILDERS,
};

/** The keys the engine draws; the panel shows only these sliders. */
export const FACE_SUPPORTED_KEYS: readonly FaceKey[] = FACE_KEYS.filter((key) => BUILDERS[key]);

const moves = (h: Handle) => h.dx !== 0 || h.dy !== 0 || h.scale !== 0 || (h.m !== undefined && h.m.some((v) => v !== 0));

function pairedGeometryHandles(face: FaceAdjustment, key: PairedGeometryKey, builder: Builder, ctx: FaceCtx, detection: DetectionResult): Handle[] {
  return (["right", "left"] as const).flatMap((side) => {
    const version = faceGeometryVersion(face, key, side);
    const value = featureInput(face, key, faceValue(face, key, side) / 100);
    const contour = key === "faceWidth" && version === 4;
    const input = { left: 0, right: 0, [side]: key === "faceWidth" && version === 3 ? value * Math.abs(value) : value };
    const revised = version >= 2;
    const wholeEye = key === "eyeSize" && revised;
    const make = contour ? faceWidthContour : wholeEye ? fullEyeSize : builder;
    const localized = localizeFeature(key, make(ctx, input), ctx, detection.segmentation);
    const protectedHandles = key === "faceWidth" && revised ? protectFacialFeatures(localized, ctx) : localized;
    const result = wholeEye ? protectedHandles.map((handle) => ({ ...handle, region: undefined,
      coreRegion: handle.region ? { ...handle.region, feather: 0.025 } : undefined })) : localized;
    return (key === "faceWidth" ? protectedHandles : result).map((handle, index) => ({ ...handle, controlId: `${key}:${side}:${index}` }));
  });
}

/** Handles for every supported key the recipe moves, in key order. */
export function buildFaceHandles(face: FaceAdjustment, points: readonly Landmark[], detection: DetectionResult): Handle[] {
  const ctx = createFaceCtx(points, detection);
  if (!ctx) return [];
  const handles: Handle[] = [];
  const protectedPeople = portraitProtection(detection, face.selected, ctx.topo);
  const tables = ctx.topo.referenceTables;
  for (const key of FACE_SUPPORTED_KEYS) {
    if (key === "faceSize" && (face.faceSizeVersion ?? 1) >= 2) continue;
    if (key === "headZoom" && face.headZoomVersion === 2) continue;
    if (face.rigidFeatureVersion === 1 && RIGID_FEATURE_KEYS.includes(key)) continue;
    if (ctx.topo.unsupportedKeys.includes(key)) continue;
    const builder = BUILDERS[key];
    if (!builder) continue;
    const raw = { left: faceValue(face, key, "left") / 100, right: faceValue(face, key, "right") / 100 };
    const ruled = {
      left: tables && (usesContourRule(face, key, raw.left) || usesFeatureBlobs(face, key, raw.left)),
      right: tables && (usesContourRule(face, key, raw.right) || usesFeatureBlobs(face, key, raw.right)),
    };
    // Paired geometry reads its own values, so it is skipped only when the rule draws both sides.
    if ((key === "eyeSize" || key === "faceWidth") && ruled.left && ruled.right) continue;
    const input = {
      left: ruled.left ? 0 : featureInput(face, key, raw.left),
      right: ruled.right ? 0 : featureInput(face, key, raw.right),
    };
    if (input.left === 0 && input.right === 0) continue;
    const built = key === "eyeSize" || key === "faceWidth" ? pairedGeometryHandles(face, key, builder, ctx, detection)
      : localizeFeature(key, builder(ctx, input), ctx, detection.segmentation);
    handles.push(...built.map((handle, index) => ({ ...handle, controlId: handle.controlId ?? `${key}:${index}`,
      ...((key in PORTRAIT_BUILDERS || key === "faceWidth" && handle.maskKind === "head")
        ? { protectedRegions: [...(handle.protectedRegions ?? []), ...protectedPeople] } : {}) })));
  }
  return handles.filter(moves);
}
