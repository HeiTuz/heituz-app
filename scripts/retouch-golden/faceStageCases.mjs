// Inputs, recipe variants and slider values of the face stage map (faceStageMap.mjs). Everything is data; the probe and the map builder read it.
import { DEFAULT_FACE, faceRange, normalizeFace, withFaceLink, withFaceValue } from "../../ui/src/lib/retouch/faceKeys.ts";
import { realDetection } from "../../tests/_retouchFaceRealFixture.ts";
import { twoFaceDetection } from "../../tests/_retouchTwoFaceFixture.ts";
import { decodeDetection, readDetectBin } from "./detectBin.mjs";

/** realDetection() with a standing pose under the chin: scripts/retouch-face-golden.ts withPose (without its second face, which lands on the first). */
function withPose(base) {
  const face = base.faces[0];
  const fw = Math.abs(face[454].x - face[234].x);
  const cx = (face[454].x + face[234].x) / 2;
  const chin = face[152];
  const pose = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  pose[0] = { ...face[1], visibility: 1 };
  pose[11] = { x: cx + fw * 1.5, y: chin.y + fw * 0.9, z: 0, visibility: 1 };
  pose[12] = { x: cx - fw * 1.5, y: chin.y + fw * 0.9, z: 0, visibility: 1 };
  pose[15] = { x: cx + fw * 2.4, y: chin.y + fw * 2.4, z: 0, visibility: 1 };
  pose[16] = { x: cx - fw * 2.4, y: chin.y + fw * 2.4, z: 0, visibility: 1 };
  const mask = base.segmentation;
  const classes = mask.classes.map((plane) => plane.slice());
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    const px = (x + 0.5) / mask.width, py = (y + 0.5) / mask.height;
    if (py > chin.y + 0.01 && Math.abs(px - cx) < fw * 1.4) {
      for (const plane of classes) plane[y * mask.width + x] = 0;
      classes[2][y * mask.width + x] = 1;
    }
  }
  return { ...base, faces: [face], poses: [pose], segmentation: { ...mask, classes }, kinds: ["face", "pose", "segmentation"] };
}

/**
 * The same detection with its content scaled by `scale` about the point (cx, cy): landmarks, pose and mask planes (nearest sample, background outside).
 * A full-body photo has a face of about 22 map cells (rigidFeatures.ts MIN_CORNER_CELLS); this gives that size with a mask that still matches the face.
 */
function shrink(base, scale, cx = 0.5, cy = 0.35) {
  const [a, b] = [base.faces[0][234], base.faces[0][454]];
  const fx = (a.x + b.x) / 2, fy = base.faces[0][1].y;
  const move = (p) => ({ ...p, x: cx + (p.x - fx) * scale, y: cy + (p.y - fy) * scale });
  const mask = base.segmentation;
  const classes = mask.classes.map(() => new Float32Array(mask.width * mask.height));
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    const sx = Math.floor((fx + ((x + 0.5) / mask.width - cx) / scale) * mask.width), sy = Math.floor((fy + ((y + 0.5) / mask.height - cy) / scale) * mask.height);
    const inside = sx >= 0 && sx < mask.width && sy >= 0 && sy < mask.height;
    mask.classes.forEach((plane, c) => { classes[c][y * mask.width + x] = inside ? plane[sy * mask.width + sx] : (c === 0 ? 1 : 0); });
  }
  return { ...base, faces: base.faces.map((face) => face.map(move)), poses: base.poses?.map((pose) => pose.map(move)) ?? null, segmentation: { ...mask, classes } };
}

/**
 * The detections. `synthetic` ones exist in a clean checkout (npm test); `photo` ones read output/retouch-golden/detect (G3), which is git-ignored.
 * plain: the fixture face and mask, no pose. pose: the same face with shoulders and wrists (hands near the face are protected). crowd: two faces side
 * by side on a double-wide image (tests/_retouchTwoFaceFixture.ts), face 0 selected. small: pose scaled to a quarter, the face size of a full-body photo.
 */
export const INPUTS = {
  plain: { kind: "synthetic", make: () => realDetection() },
  pose: { kind: "synthetic", make: () => withPose(realDetection()) },
  crowd: { kind: "synthetic", make: () => twoFaceDetection() },
  small: { kind: "synthetic", make: () => shrink(withPose(realDetection()), 0.25) },
  ...Object.fromEntries(["juri-frontal", "xiaolan-frontal", "juri-fullbody-standing"].map((id) => [id, { kind: "photo", make: () => decodeDetection(readDetectBin(id).bytes, id) }])),
};
export const SYNTHETIC_INPUTS = Object.keys(INPUTS).filter((name) => INPUTS[name].kind === "synthetic");
export const PHOTO_INPUTS = Object.keys(INPUTS).filter((name) => INPUTS[name].kind === "photo");
/** The input the per-key base record is measured on (the quick test measures only this one). */
export const BASE_INPUT = "pose";

const cache = new Map();
export function detectionOf(name) {
  if (!cache.has(name)) cache.set(name, INPUTS[name].make());
  return cache.get(name);
}

/** A face recipe from a base recipe with one key set directly (not through withFaceValue, so the version fields stay as the variant says). */
export const faceWith = (base, key, value, side = "both") => {
  const face = { ...base, values: { ...base.values }, right: { ...base.right } };
  if (side !== "right") face.values[key] = value;
  if (side !== "left") { if (base.unlinked.includes(key)) face.right[key] = value; }
  return face;
};

/** Version axes the one-at-a-time variants walk, from the latest (DEFAULT_FACE) to older; `undefined` removes the field (the engine reads a missing field as the oldest path). */
export const AXES = {
  contourVersion: [undefined, 1, 2, 3, 4],
  featureVersion: [undefined, 1, 2, 3],
  faceSizeVersion: [1, 2],
  headZoomVersion: [undefined],
  rigidFeatureVersion: [undefined],
  eyeSizeVersion: [1],
  faceWidthVersion: [1, 2, 3],
};
const withAxis = (field, value) => {
  const face = { ...DEFAULT_FACE };
  if (value === undefined) delete face[field]; else face[field] = value;
  return face;
};
/** name -> base recipe: `current` is DEFAULT_FACE, `legacy` a recipe saved before any version field (normalizeFace of values only), then one axis at a time. */
export const VARIANTS = {
  current: DEFAULT_FACE,
  legacy: normalizeFace({ values: {} }),
  ...Object.fromEntries(Object.entries(AXES).flatMap(([field, values]) => values.map((value) => [`${field}=${value === undefined ? "none" : value}`, withAxis(field, value)]))),
};

/** Slider values: the two ends and one middle value on each side (a unipolar key has the 100 end and 50). */
export function valuesOf(key, { ends = true, mids = true } = {}) {
  const { min, max } = faceRange(key);
  return [...(ends ? [min < 0 ? min : null, max] : []), ...(mids ? [min < 0 ? min / 2 : null, max / 2] : [])].filter((v) => v !== null).sort((a, b) => a - b);
}

/** Paired keys: the side recipes, the person's left (`values`) and right (`right`) set apart. */
export const sideRecipes = (key, value) => ({
  "right-only": faceWith(withFaceLink(DEFAULT_FACE, key, false), key, value, "right"),
  "left-only": faceWith(withFaceLink(DEFAULT_FACE, key, false), key, value, "left"),
  split: faceWith(faceWith(withFaceLink(DEFAULT_FACE, key, false), key, value, "left"), key, -value, "right"),
});

/**
 * faceWidth with one side upgraded over a legacy width version: the recipe keeps a baseline and applyFaceWarp builds the reference handles
 * twice. `handles` also removes contourVersion, so the handles (not the contour rule) draw faceWidth.
 */
export function mixedWidthRecipe(value, { handles = false } = {}) {
  const start = { ...DEFAULT_FACE, faceWidthVersion: 3 };
  if (handles) delete start.contourVersion;
  return withFaceValue(withFaceLink(start, "faceWidth", false), "faceWidth", value, "left");
}
