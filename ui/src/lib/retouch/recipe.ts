/**
 * The retouch recipe is plain JSON. Nothing is rendered into a version until the user
 * applies it, so the panel only ever holds this object; the canvas version history keeps
 * the baked results.
 */
import { DEFAULT_BODY, type BodyAdjustment } from "./bodyWarp";
import { bodyWidthActive } from "./bodyWidth";
import { bodyShiftActive } from "./torsoLength";
import { bodyBlobsActive } from "./bodyBlobs";
import { bodyHeadSizeActive } from "./bodyHeadSize";
import type { BrushStroke } from "./brushWarp";
import { blankFace, DEFAULT_FACE, faceActive, faceHasState, MAX_FACE_INDEX, normalizeFace, normalizeOtherFaces, type FaceAdjustment, type OtherFaces } from "./faceKeys";
import { DEFAULT_SKIN, normalizeSkin, skinActive, type SkinAdjustment } from "./skinRecipe";
import { DEFAULT_GRADE, isGradeNeutral, normalizeGrade, type GradeParams } from "./gradeRecipe";
import { localActive, normalizeLocals, type LocalAdjustment } from "./localRecipe";
import { DEFAULT_FILTER, filterActive, normalizeFilter, type FilterSelection } from "./filterRecipe";
export type LevelsChannel = "rgb" | "r" | "g" | "b";
export type CurveChannel = "rgb" | "luma" | "r" | "g" | "b";

export interface LevelsParams {
  inBlack: number;
  gamma: number;
  inWhite: number;
  outBlack: number;
  outWhite: number;
}

export interface CurvePoint {
  x: number;
  y: number;
}

export interface ColorParams {
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  brightness: number;
  saturation: number;
}

export interface RetouchRecipe {
  version: 1;
  color: ColorParams;
  levels: Record<LevelsChannel, LevelsParams>;
  curves: Record<CurveChannel, CurvePoint[]>;
  body: BodyAdjustment;
  brush: BrushStroke[];
  /** The selected face. Its `selected` is an index into DetectionResult.faces; the other faces are in `otherFaces`. */
  face: FaceAdjustment;
  /**
   * Index of the selected face; the one number behind face.selected and skin.selected, which selectFace keeps equal to it.
   * Missing in recipes saved before multi-face support: readRecipe fills it from face.selected.
   */
  selectedFace?: number;
  /** The adjustments of every face that is not selected, by face index; absent or {} when only one face was edited. */
  otherFaces?: OtherFaces;
  skin: SkinAdjustment;
  grade: GradeParams;
  locals: LocalAdjustment[];
  filter: FilterSelection;
}

export const LEVELS_CHANNELS: readonly LevelsChannel[] = ["rgb", "r", "g", "b"];
export const CURVE_CHANNELS: readonly CurveChannel[] = ["rgb", "luma", "r", "g", "b"];

export const DEFAULT_COLOR: ColorParams = {
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  brightness: 0,
  saturation: 0,
};

export const DEFAULT_LEVELS: LevelsParams = { inBlack: 0, gamma: 1, inWhite: 1, outBlack: 0, outWhite: 1 };
export const MIN_LEVEL_GAP = 0.01;
export const GAMMA_MIN = 0.1;
export const GAMMA_MAX = 9.99;

const identityCurve = (): CurvePoint[] => [{ x: 0, y: 0 }, { x: 1, y: 1 }];

export const DEFAULT_RECIPE: RetouchRecipe = {
  version: 1,
  color: DEFAULT_COLOR,
  levels: { rgb: DEFAULT_LEVELS, r: DEFAULT_LEVELS, g: DEFAULT_LEVELS, b: DEFAULT_LEVELS },
  curves: { rgb: identityCurve(), luma: identityCurve(), r: identityCurve(), g: identityCurve(), b: identityCurve() },
  body: DEFAULT_BODY,
  brush: [],
  face: DEFAULT_FACE,
  selectedFace: 0,
  otherFaces: {},
  skin: DEFAULT_SKIN,
  grade: DEFAULT_GRADE,
  locals: [],
  filter: DEFAULT_FILTER,
};

export function withColor(recipe: RetouchRecipe, patch: Partial<ColorParams>): RetouchRecipe {
  return { ...recipe, color: { ...recipe.color, ...patch } };
}

export function withLevels(recipe: RetouchRecipe, channel: LevelsChannel, patch: Partial<LevelsParams>): RetouchRecipe {
  return { ...recipe, levels: { ...recipe.levels, [channel]: { ...recipe.levels[channel], ...patch } } };
}

export function withCurve(recipe: RetouchRecipe, channel: CurveChannel, points: CurvePoint[]): RetouchRecipe {
  return { ...recipe, curves: { ...recipe.curves, [channel]: points } };
}

export function isLevelsNeutral(levels: LevelsParams): boolean {
  return levels.inBlack === 0 && levels.inWhite === 1 && levels.gamma === 1 && levels.outBlack === 0 && levels.outWhite === 1;
}

export function isCurveNeutral(points: CurvePoint[]): boolean {
  return points.length === 2 && points[0].x === 0 && points[0].y === 0 && points[1].x === 1 && points[1].y === 1;
}

export function isColorNeutral(color: ColorParams): boolean {
  return (Object.keys(DEFAULT_COLOR) as (keyof ColorParams)[]).every((key) => color[key] === 0);
}

/** True when the levels and curves tables would be the identity (the shader skips them). */
export function isTableStageNeutral(recipe: RetouchRecipe): boolean {
  return LEVELS_CHANNELS.every((c) => isLevelsNeutral(recipe.levels[c]))
    && CURVE_CHANNELS.every((c) => isCurveNeutral(recipe.curves[c]));
}

export function isRecipeNeutral(recipe: RetouchRecipe): boolean {
  return isColorNeutral(recipe.color) && isTableStageNeutral(recipe)
    && isGradeNeutral(recipe.grade ?? DEFAULT_GRADE)
    && !(recipe.locals ?? []).some(localActive)
    && !filterActive(recipe.filter ?? DEFAULT_FILTER)
    && !bodyShiftActive(recipe.body) && !bodyBlobsActive(recipe.body) && !bodyHeadSizeActive(recipe.body) && recipe.body.legs === 0 && !bodyWidthActive(recipe.body) && !faceActive(recipe.face) && !Object.values(recipe.otherFaces ?? {}).some(faceActive) && recipe.brush.length === 0 && !skinActive(recipe.skin);
}

/** Older recipes have no horizontal body keys. Missing or non-finite values stay at identity. */
export function normalizeBody(raw: unknown): BodyAdjustment {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<BodyAdjustment>;
  const width = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  const body: BodyAdjustment = {
    ...DEFAULT_BODY,
    ...input,
    bodyWidth: width(input.bodyWidth),
    waistLeft: width(input.waistLeft),
    waistRight: width(input.waistRight),
    thigh: width(input.thigh),
    shank: width(input.shank),
    neckLength: width(input.neckLength),
    waistLength: width(input.waistLength),
    height: Math.max(0, width(input.height)),
    shoulder: Math.max(0, width(input.shoulder)),
    trapezius: Math.max(0, width(input.trapezius)),
    neckWidth: Math.max(0, width(input.neckWidth)),
    chest: width(input.chest),
    pelvis: Math.max(0, width(input.pelvis)),
    arm: width(input.arm),
    waistContourLeft: width(input.waistContourLeft),
    waistContourRight: width(input.waistContourRight),
    waistContourLinked: input.waistContourLinked !== false && width(input.waistContourLeft) === width(input.waistContourRight),
  };
  // A saved recipe without legWidthVersion keeps the older thigh and shank squeeze it was made with.
  if (input.legWidthVersion !== 1) delete body.legWidthVersion;
  if (input.bodyWidthVersion !== 1 && input.bodyWidthVersion !== 2) delete body.bodyWidthVersion;
  if (input.waistContourVersion !== 1) delete body.waistContourVersion;
  // headSize is not in DEFAULT_BODY (the generated Rust tables mirror it), so a recipe without one stays without one.
  if (width(input.headSize) !== 0) body.headSize = width(input.headSize);
  else delete body.headSize;
  if (body.headSize === undefined || !Number.isInteger(input.headSizeFace) || (input.headSizeFace as number) < 0) delete body.headSizeFace;
  if (input.neckLengthVersion !== 1) delete body.neckLengthVersion;
  if (input.torsoVersion !== 1) delete body.torsoVersion;
  return body;
}

export type RecipeSection = "color" | "levels" | "curves" | "body" | "face" | "brush" | "skin" | "grade" | "locals" | "filter";

/** Returns one section to its defaults and leaves the others alone. */
export function resetSection(recipe: RetouchRecipe, section: RecipeSection): RetouchRecipe {
  if (section === "grade") return { ...recipe, grade: DEFAULT_GRADE };
  if (section === "locals") return { ...recipe, locals: [] };
  if (section === "filter") return { ...recipe, filter: DEFAULT_FILTER };
  if (section === "color") return { ...recipe, color: DEFAULT_COLOR };
  if (section === "levels") return { ...recipe, levels: DEFAULT_RECIPE.levels };
  if (section === "body") return { ...recipe, body: DEFAULT_BODY };
  if (section === "face") return { ...recipe, face: { ...DEFAULT_FACE, selected: recipe.face.selected }, otherFaces: {} };
  if (section === "brush") return { ...recipe, brush: [] };
  if (section === "skin") return { ...recipe, skin: { ...DEFAULT_SKIN, selected: recipe.face.selected } };
  return { ...recipe, curves: DEFAULT_RECIPE.curves };
}

/** The whole recipe back to its defaults, except which face is selected: reset is not a change of face. */
export function resetRecipe(recipe: RetouchRecipe): RetouchRecipe {
  const selected = recipe.face.selected;
  return { ...DEFAULT_RECIPE, selectedFace: selected, face: { ...DEFAULT_FACE, selected }, skin: { ...DEFAULT_SKIN, selected } };
}

/**
 * Makes `index` the selected face. recipe.face holds the adjustment of the selected face, so the values of the face being
 * left go to otherFaces and the ones the new face had come back (a face nobody edited starts blank). Selecting the same
 * face, or an index outside 0..MAX_FACE_INDEX, changes nothing. Face, skin and selectedFace all move together, which is
 * what keeps a value from "moving" to another face when the selection changes. The leaving face is recipe.face.selected,
 * the one old screen code reads and writes.
 *
 * The tone keys (cheekPlump, foreheadPlump, smile, faceHighlight) are drawn for every face that has a value, like the warp keys:
 * renderer.ts setWarp hands portraitFaces(face, otherFaces) to PortraitPipeline, which runs one pass per face.
 */
export function selectFace(recipe: RetouchRecipe, index: number): RetouchRecipe {
  if (!Number.isInteger(index) || index < 0 || index > MAX_FACE_INDEX) return recipe;
  const from = recipe.face.selected;
  if (index === from) return recipe.selectedFace === index && recipe.skin.selected === index ? recipe : { ...recipe, selectedFace: index, skin: { ...recipe.skin, selected: index } };
  const others: OtherFaces = { ...recipe.otherFaces };
  if (faceHasState(recipe.face)) others[from] = { ...recipe.face, selected: from };
  else delete others[from];
  const incoming = others[index] ?? blankFace(index);
  delete others[index];
  return { ...recipe, selectedFace: index, face: { ...incoming, selected: index }, otherFaces: others, skin: { ...recipe.skin, selected: index } };
}

/** Reads a recipe saved by an older build (no skin section, flat face sliders) and fills what is missing with the defaults. */
export function readRecipe(raw: unknown): RetouchRecipe {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<RetouchRecipe>;
  const face = normalizeFace(input.face);
  // One selection for the whole recipe. Recipes from before multi-face support kept it twice (face, skin) and could disagree:
  // the face section decides, as it holds the values that move with it.
  const selected = face.selected;
  return {
    ...DEFAULT_RECIPE, ...input, version: 1, body: normalizeBody(input.body), face, selectedFace: selected,
    otherFaces: normalizeOtherFaces(input.otherFaces, selected), skin: { ...normalizeSkin(input.skin), selected },
    grade: normalizeGrade(input.grade), locals: normalizeLocals(input.locals), filter: normalizeFilter(input.filter),
  };
}
