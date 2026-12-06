/**
 * The face reshape and face appearance controls of the retouch panel (R7).
 * Names and directions follow the reference's Facial Reshape and Eyes panels where the reference documents them; every key is a
 * slider the user moves. Bipolar keys run -100..100 around 0, symmetry and appearance keys 0..100.
 */

/*
 * Direction of +100 on the photo (the engine in face/*.ts follows this; - is the opposite):
 * shape: faceSize larger face; faceWidth wider; faceLift moves that side's whole face outline (temple to chin) outward; facePitch lowers the
 *   mid-face (the reference 30010 measured: nose/centre moves down, hairline and jaw edges stay), so + is a downward shift;
 *   temple/cheekbone fuller outward; jaw slimmer (jaw line inward);
 *   vShape pointier (lower jaw inward); jawlineLength jaw angle lower; hairline hairline raised; foreheadHeight taller;
 *   foreheadWidth wider; philtrum longer (mouth lower); middleSection longer (nose base lower);
 *   lowerSection longer (chin lower); chinTaper pointier (chin sides inward); chinLength longer; chinShape wider chin.
 * brows: browThickness thicker; browDistance farther apart; browTilt outer end up; browArch higher arch; browPosition higher.
 * eyes: eyeSize/eyeballSize larger; eyeHeight taller; eyeWidth wider; eyeDistance farther apart;
 *   eyeInner/eyeOuter corner extends (inner toward the nose, outer away from it); eyeTilt outer corner up; eyePosition higher.
 * nose: noseSize larger; noseLength shorter (tip up); noseShift toward the photo's right; noseBridge wider bridge;
 *   noseWidth wider; noseTip larger tip.
 * mouth: mouthSize larger; mouthWidth wider; mouthVertical higher on the face; mouthShift toward the photo's right;
 *   lipMShape deeper M (bow peaks up); mouthTilt photo-right corner down; upperLip/lowerLip thicker; smile corners up.
 * symmetry (0..100): faceSymmetry pulls the person's right side toward the mirror of the left; eyeLevel levels the eyes;
 *   eyeBalance grows the smaller eye toward the larger one.
 */
export const FACE_GROUPS = {
  shape: [
    "faceSize", "faceWidth", "temple", "cheekbone", "jaw", "vShape", "jawlineLength", "hairline",
    "foreheadHeight", "foreheadWidth", "philtrum", "middleSection", "lowerSection", "chinTaper", "chinLength", "chinShape",
    "faceLift", "facePitch",
  ],
  brows: ["browThickness", "browDistance", "browTilt", "browArch", "browPosition"],
  eyes: [
    "eyeSize", "eyeballSize", "eyeHeight", "eyeWidth", "eyeDistance", "eyeInner", "eyeOuter", "eyeTilt", "eyePosition",
  ],
  nose: ["noseSize", "noseLength", "noseShift", "noseBridge", "noseWidth", "noseTip"],
  mouth: ["mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "lipMShape", "mouthTilt", "upperLip", "lowerLip", "smile"],
  symmetry: ["faceSymmetry", "eyeLevel", "eyeBalance"],
  neck: ["neckLeft", "neckRight"],
  portrait: ["doubleChin", "cheekPlump", "foreheadPlump", "headZoom", "faceHighlight"],
} as const;

export type FaceGroup = keyof typeof FACE_GROUPS;
export type FaceKey = (typeof FACE_GROUPS)[FaceGroup][number];
export type FaceValues = Record<FaceKey, number>;

export const FACE_KEYS: readonly FaceKey[] = Object.values(FACE_GROUPS).flat();

/** Keys that move a whole feature and keep its shape; the skin around it does the stretching. */
export const RIGID_FEATURE_KEYS: readonly FaceKey[] = ["foreheadHeight", "foreheadWidth", "hairline", "browPosition", "browDistance", "browTilt", "philtrum", "middleSection", "lowerSection", "noseSize", "noseLength", "noseShift", "noseWidth", "mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "mouthTilt", "upperLip", "lowerLip", "lipMShape", "noseBridge", "noseTip", "chinShape", "chinTaper", "eyeInner", "eyeOuter", "facePitch"];

/** 0..100 sliders; every other face key is -100..100 around 0. */
export const UNIPOLAR_FACE_KEYS: ReadonlySet<FaceKey> = new Set<FaceKey>(["faceSymmetry", "eyeLevel", "eyeBalance", "doubleChin", "cheekPlump", "foreheadPlump", "faceHighlight"]);

/** Keys with a left and a right side that the user may unlink and set apart (the person's left/right). */
export const PAIRED_FACE_KEYS: ReadonlySet<FaceKey> = new Set<FaceKey>([
  "faceWidth", "vShape", "temple", "cheekbone", "jaw", "faceLift", "foreheadWidth",
  "browThickness", "browDistance", "browTilt", "browArch", "browPosition",
  "eyeSize", "eyeballSize", "eyeHeight", "eyeWidth", "eyeDistance", "eyeInner", "eyeOuter", "eyeTilt", "eyePosition",
]);

export interface FaceWidthBaselineSide {
  value: number;
  version: 1 | 2 | 3;
}

export interface FaceWidthBaseline {
  left: FaceWidthBaselineSide;
  right: FaceWidthBaselineSide;
}

export function faceRange(key: FaceKey): { min: number; max: number } {
  return UNIPOLAR_FACE_KEYS.has(key) ? { min: 0, max: 100 } : { min: -100, max: 100 };
}

export interface FaceAdjustment {
  /** Missing keeps the original handles; 2 uses the forehead mesh, 3 anchors the mesh between the brows. */
  faceSizeVersion?: 1 | 2 | 3;
  /** 2 draws Head Size with the contour mesh (face/headContourMesh.ts): the whole outline moves and the features stay. */
  headZoomVersion?: 2;
  /** 1 moves whole features for RIGID_FEATURE_KEYS (face/rigidFeatures.ts) instead of pulling a few landmarks. */
  rigidFeatureVersion?: 1;
  eyeSizeVersion?: 1 | 2;
  /** Independent right-eye geometry while eye size is unlinked. */
  eyeSizeRightVersion?: 1 | 2;
  faceWidthVersion?: 1 | 2 | 3 | 4;
  faceWidthRightVersion?: 1 | 2 | 3 | 4;
  faceWidthBaseline?: FaceWidthBaseline;
  /**
   * 1 draws the keys in face/referenceContourTemplates.ts with reference-fitted contour rule instead of their handles; 2 also
   * draws the keys whose template says `since: 2` (chin taper, its -100 end); 3 also bends the slider of the keys in
   * CONTOUR_RESPONSE (face/referenceContourRule.ts) the way the reference's mid values do; 4 also narrows the eye and brow guard of
   * the temple key (TEMPLE_PROTECT there); 5 also draws faceLift with the reference head contour rule
   * (face/referenceContourTemplates.ts). Missing in saved recipes keeps the handles they were made with.
   */
  contourVersion?: 1 | 2 | 3 | 4 | 5;
  /**
   * 1 scales the mouth, nose and eye sliders by reference-measured gains in face/referenceFeatureGains.ts; 2 also draws the
   * keys in face/referenceFeatureBlobs.ts with the fitted feature blobs instead of their handles; 3 also draws eye tilt with
   * blobs; 4 draws FEATURE_V4_KEYS with the version 4 blobs there. Missing in saved recipes keeps the strengths they were
   * made with.
   */
  featureVersion?: 1 | 2 | 3 | 4;
  /** Index into DetectionResult.faces. */
  selected: number;
  /** Linked value, and the person's left side when the key is unlinked. */
  values: FaceValues;
  /** The person's right side for unlinked paired keys. */
  right: Partial<FaceValues>;
  unlinked: FaceKey[];
}

const zeros = (): FaceValues => Object.fromEntries(FACE_KEYS.map((key) => [key, 0])) as FaceValues;

export const DEFAULT_FACE: FaceAdjustment = { selected: 0, values: zeros(), right: {}, unlinked: [], faceSizeVersion: 3, headZoomVersion: 2, rigidFeatureVersion: 1, eyeSizeVersion: 2, faceWidthVersion: 4, contourVersion: 5, featureVersion: 4 };

/** The keys whose blobs changed in featureVersion 4 (face/featureBlobGeometry.ts FACE_BLOB_SPECS_V4); editing one raises a recipe to 4. */
export const FEATURE_V4_KEYS: readonly FaceKey[] = ["eyeDistance", "eyePosition", "browArch", "foreheadHeight", "eyeHeight"];

const PAIRED_GEOMETRY = {
  eyeSize: { main: "eyeSizeVersion", right: "eyeSizeRightVersion", latest: 2 },
  faceWidth: { main: "faceWidthVersion", right: "faceWidthRightVersion", latest: 4 },
} as const;
export type PairedGeometryKey = keyof typeof PAIRED_GEOMETRY;
const hasPairedGeometry = (key: FaceKey): key is PairedGeometryKey => key === "eyeSize" || key === "faceWidth";

/** The value on one side; unpaired keys and linked keys give the same value on both. */
export function faceValue(face: FaceAdjustment, key: FaceKey, side: "left" | "right" = "left"): number {
  if (side === "right" && face.unlinked.includes(key)) return face.right[key] ?? face.values[key];
  return face.values[key];
}

export function faceGeometryVersion(face: FaceAdjustment, key: PairedGeometryKey, side: "left" | "right"): 1 | 2 | 3 | 4 {
  const fields = PAIRED_GEOMETRY[key];
  return (side === "right" && face.unlinked.includes(key) ? face[fields.right] : undefined) ?? face[fields.main] ?? 1;
}

export function faceActive(face: FaceAdjustment): boolean {
  return FACE_KEYS.some((key) => face.values[key] !== 0 || (face.right[key] ?? 0) !== 0);
}

/**
 * The adjustments of the faces that are not selected, keyed by index into DetectionResult.faces (recipe.otherFaces).
 * recipe.face holds the selected face, so an index is never in both places; selectFace (recipe.ts) swaps them.
 */
export type OtherFaces = Record<number, FaceAdjustment>;

/** Highest face index a saved recipe may carry; the detector returns at most four faces, skin.selected allows 64. */
export const MAX_FACE_INDEX = 64;

/** What a face nobody edited looks like: the defaults of a new recipe, aimed at one face index. */
export function blankFace(selected: number): FaceAdjustment {
  return { ...DEFAULT_FACE, selected };
}

/** True when a face differs from a blank one in a way worth keeping: a value, or a key the user unlinked. */
export function faceHasState(face: FaceAdjustment): boolean {
  return faceActive(face) || face.unlinked.length > 0;
}

const isFaceIndex = (value: number): boolean => Number.isInteger(value) && value >= 0 && value <= MAX_FACE_INDEX;

/**
 * Reads recipe.otherFaces of a saved recipe. Recipes from before multi-face support have none, which gives {}.
 * Entries with a bad index, the selected index (recipe.face owns it) or nothing in them are dropped; the rest are
 * normalized like recipe.face and carry their own index in `selected`.
 */
export function normalizeOtherFaces(raw: unknown, selected: number): OtherFaces {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: OtherFaces = {};
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    const index = Number(name);
    if (!isFaceIndex(index) || index === selected) continue;
    const face = normalizeFace(entry && typeof entry === "object" ? { ...entry, selected: index } : undefined);
    if (faceHasState(face)) out[index] = face;
  }
  return out;
}

const clamp = (key: FaceKey, value: unknown): number => {
  const { min, max } = faceRange(key);
  const n = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return Math.max(min, Math.min(max, n));
};

/**
 * Older recipes stored six flat -50..50 sliders. They map onto the new keys at twice the value, with the signs the
 * new keys use (+ is bigger, wider, longer, higher, slimmer jaw): the old face width and nose moved inward on +, the
 * old mouth widened on +, the old chin lengthened on +.
 */
const LEGACY: Record<string, [FaceKey, number]> = {
  width: ["faceWidth", -2], jaw: ["jaw", 2], chin: ["chinLength", 2], eyes: ["eyeSize", 2], nose: ["noseWidth", -2], mouth: ["mouthWidth", 2],
};

export function normalizeFace(raw: unknown): FaceAdjustment {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const values = zeros();
  const savedValues = (input.values && typeof input.values === "object" ? input.values : {}) as Record<string, unknown>;
  for (const key of FACE_KEYS) values[key] = clamp(key, savedValues[key]);
  for (const [old, [key, factor]] of Object.entries(LEGACY)) {
    if (typeof input[old] === "number" && !("values" in input)) values[key] = clamp(key, (input[old] as number) * factor);
  }
  const savedRight = (input.right && typeof input.right === "object" ? input.right : {}) as Record<string, unknown>;
  const unlinked = Array.isArray(input.unlinked)
    ? input.unlinked.filter((key): key is FaceKey => PAIRED_FACE_KEYS.has(key as FaceKey)) : [];
  const right: Partial<FaceValues> = {};
  for (const key of unlinked) right[key] = clamp(key, savedRight[key] ?? values[key]);
  const selected = typeof input.selected === "number" && Number.isInteger(input.selected) && input.selected >= 0 ? input.selected : 0;
  const face: FaceAdjustment = { selected, values, right, unlinked, faceSizeVersion: input.faceSizeVersion === 3 ? 3 : input.faceSizeVersion === 2 ? 2 : 1 };
  if (input.headZoomVersion === 2) face.headZoomVersion = 2;
  if (input.rigidFeatureVersion === 1) face.rigidFeatureVersion = 1;
  for (const key of ["eyeSize", "faceWidth"] as const) {
    const fields = PAIRED_GEOMETRY[key];
    face[fields.main] = input[fields.main] === 2 ? 2 : 1;
    const rightVersion = input[fields.right];
    if (unlinked.includes(key) && (rightVersion === 1 || rightVersion === 2)) face[fields.right] = rightVersion;
  }
  const widthVersion = input.faceWidthVersion;
  if (widthVersion === 3 || widthVersion === 4) face.faceWidthVersion = widthVersion;
  const widthRightVersion = input.faceWidthRightVersion;
  if (unlinked.includes("faceWidth") && (widthRightVersion === 3 || widthRightVersion === 4)) face.faceWidthRightVersion = widthRightVersion;
  const baseline = normalizeWidthBaseline(input.faceWidthBaseline, face);
  if (baseline) face.faceWidthBaseline = baseline;
  if (input.contourVersion === 1 || input.contourVersion === 2 || input.contourVersion === 3 || input.contourVersion === 4 || input.contourVersion === 5) face.contourVersion = input.contourVersion;
  if (input.featureVersion === 1 || input.featureVersion === 2 || input.featureVersion === 3 || input.featureVersion === 4) face.featureVersion = input.featureVersion;
  return face;
}

function normalizeWidthBaseline(raw: unknown, face: FaceAdjustment): FaceWidthBaseline | undefined {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const side = (value: unknown): FaceWidthBaselineSide | null => {
    const entry = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    if (entry.version !== 1 && entry.version !== 2 && entry.version !== 3) return null;
    if (typeof entry.value !== "number" || !Number.isFinite(entry.value)) return null;
    return { value: Math.max(-100, Math.min(100, entry.value)), version: entry.version };
  };
  const left = side(input.left);
  const right = side(input.right);
  if (!left || !right || mixedWidthSides(face).upgraded === null) return undefined;
  return { left, right };
}

function upgradePairedGeometry(face: FaceAdjustment, key: PairedGeometryKey, side: "left" | "right" | "both"): FaceAdjustment {
  const fields = PAIRED_GEOMETRY[key];
  if (!face.unlinked.includes(key) || side === "both") {
    const next: FaceAdjustment = { ...face, [fields.main]: fields.latest };
    delete next[fields.right];
    return next;
  }
  if (side === "right") return { ...face, [fields.right]: fields.latest };
  return { ...face, [fields.main]: fields.latest, [fields.right]: faceGeometryVersion(face, key, "right") };
}

function mixedWidthSides(face: FaceAdjustment): { upgraded: "left" | "right" | null } {
  if (!face.unlinked.includes("faceWidth")) return { upgraded: null };
  const leftIs4 = faceGeometryVersion(face, "faceWidth", "left") === 4;
  const rightIs4 = faceGeometryVersion(face, "faceWidth", "right") === 4;
  if (leftIs4 === rightIs4) return { upgraded: null };
  return { upgraded: leftIs4 ? "left" : "right" };
}

function dropWidthBaseline(face: FaceAdjustment): FaceAdjustment {
  if (face.faceWidthBaseline === undefined) return face;
  const next = { ...face };
  delete next.faceWidthBaseline;
  return next;
}

export function withFaceValue(face: FaceAdjustment, key: FaceKey, value: number, side: "left" | "right" | "both" = "both"): FaceAdjustment {
  const v = clamp(key, value);
  if (key === "faceSize") return { ...face, faceSizeVersion: 3, values: { ...face.values, faceSize: v } };
  if (key === "headZoom") return { ...face, headZoomVersion: 2, values: { ...face.values, headZoom: v } };
  if (key === "faceWidth") return withFaceWidthValue(face, v, side);
  // Editing temple on a contourVersion 3 recipe moves it to 4, which only changes how temple itself is drawn.
  // Editing faceLift on a contourVersion 4 recipe moves it to 5, which only changes how faceLift itself is drawn.
  const next = key === "eyeTilt" ? { ...face, featureVersion: face.featureVersion === 4 ? 4 as const : 3 as const }
    : FEATURE_V4_KEYS.includes(key) && face.featureVersion === 3 ? { ...face, featureVersion: 4 as const }
    : key === "temple" && face.contourVersion === 3 ? { ...face, contourVersion: 4 as const }
    : key === "faceLift" && face.contourVersion === 4 ? { ...face, contourVersion: 5 as const }
    : hasPairedGeometry(key) ? upgradePairedGeometry(face, key, side) : face;
  if (side === "right") return { ...next, right: { ...next.right, [key]: v } };
  if (side === "both" && next.unlinked.includes(key)) {
    return { ...next, values: { ...next.values, [key]: v }, right: { ...next.right, [key]: v } };
  }
  return { ...next, values: { ...next.values, [key]: v } };
}

function withFaceWidthValue(face: FaceAdjustment, v: number, side: "left" | "right" | "both"): FaceAdjustment {
  const edited = upgradePairedGeometry(face, "faceWidth", side);
  if (side === "both" || !edited.unlinked.includes("faceWidth")) {
    if (side === "both" && edited.unlinked.includes("faceWidth")) {
      return dropWidthBaseline({ ...edited, values: { ...edited.values, faceWidth: v }, right: { ...edited.right, faceWidth: v } });
    }
    return dropWidthBaseline({ ...edited, values: { ...edited.values, faceWidth: v } });
  }
  const preSide = mixedWidthSides(face).upgraded;
  if (face.faceWidthBaseline && preSide === side) {
    return { ...edited, right: side === "right" ? { ...edited.right, faceWidth: v } : edited.right, values: side === "left" ? { ...edited.values, faceWidth: v } : edited.values };
  }
  if (preSide !== null) {
    const closed = preSide !== side ? dropWidthBaseline(edited) : edited;
    return { ...closed, right: side === "right" ? { ...closed.right, faceWidth: v } : closed.right, values: side === "left" ? { ...closed.values, faceWidth: v } : closed.values };
  }
  const legacyVersion = (version: 1 | 2 | 3 | 4 | undefined): version is 1 | 2 | 3 => version === 1 || version === 2 || version === 3;
  const leftVersion = faceGeometryVersion(face, "faceWidth", "left");
  const rightVersion = faceGeometryVersion(face, "faceWidth", "right");
  if (!legacyVersion(leftVersion) || !legacyVersion(rightVersion)) {
    return { ...edited, right: side === "right" ? { ...edited.right, faceWidth: v } : edited.right, values: side === "left" ? { ...edited.values, faceWidth: v } : edited.values };
  }
  const baseline = face.faceWidthBaseline ?? {
    left: { value: faceValue(face, "faceWidth", "left"), version: leftVersion },
    right: { value: faceValue(face, "faceWidth", "right"), version: rightVersion },
  };
  const values = side === "left" ? { ...edited.values, faceWidth: v } : edited.values;
  const right = side === "right" ? { ...edited.right, faceWidth: v } : edited.right;
  return { ...edited, values, right, faceWidthBaseline: baseline };
}

export function withFaceLink(face: FaceAdjustment, key: FaceKey, linked: boolean): FaceAdjustment {
  if (!PAIRED_FACE_KEYS.has(key)) return face;
  if (!linked && face.unlinked.includes(key)) return face;
  const next = key === "faceWidth" ? dropWidthBaseline({ ...face }) : { ...face };
  if (hasPairedGeometry(key)) delete next[PAIRED_GEOMETRY[key].right];
  if (linked) {
    const right = { ...face.right };
    delete right[key];
    return { ...next, unlinked: face.unlinked.filter((k) => k !== key), right };
  }
  return { ...next, unlinked: [...face.unlinked, key], right: { ...face.right, [key]: face.values[key] } };
}

export function faceWidthReference(face: FaceAdjustment): FaceAdjustment | null {
  const baseline = face.faceWidthBaseline;
  const { upgraded } = mixedWidthSides(face);
  if (!baseline || upgraded === null) return null;
  const reference: FaceAdjustment = { ...face };
  if (upgraded === "left") {
    reference.faceWidthVersion = baseline.left.version;
    reference.values = { ...face.values, faceWidth: baseline.left.value };
  } else {
    reference.faceWidthRightVersion = baseline.right.version;
    reference.right = { ...face.right, faceWidth: baseline.right.value };
  }
  delete reference.faceWidthBaseline;
  return reference;
}

export function resetFaceGroup(face: FaceAdjustment, group: FaceGroup): FaceAdjustment {
  return resetFaceKeys(face, FACE_GROUPS[group]);
}

export function resetFaceKeys(face: FaceAdjustment, keys: readonly FaceKey[]): FaceAdjustment {
  const values = { ...face.values };
  const right = { ...face.right };
  for (const key of keys) { values[key] = 0; delete right[key]; }
  const next = { ...face, values, right, unlinked: face.unlinked.filter((k) => !keys.includes(k)) };
  if (!keys.includes("faceWidth")) return next;
  const reset: FaceAdjustment = { ...next, faceWidthVersion: 4 };
  delete reset.faceWidthRightVersion;
  return dropWidthBaseline(reset);
}
