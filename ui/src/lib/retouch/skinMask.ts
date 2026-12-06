import { SEGMENT_CLASSES, type DetectionResult, type Landmark, type SegmentationMasks } from "./detectTypes";
import {
  ringsOf,
  blurPlane, faceWidth, fillDisc, fillPolygon, grow, mouthOpen, newPlane, ring, type Plane, type Pt,
} from "./skinGeometry";
import type { SkinScope } from "./skinRecipe";
import { buildRegions, type RegionPlanes } from "./skinRegions";
import { createClassSampler, sampleClass, type ClassSampler } from "./faceSegmentation";
import { topologyForPoints } from "./face/topology";

const CLASS = Object.fromEntries(SEGMENT_CLASSES.map((name, index) => [name, index])) as Record<(typeof SEGMENT_CLASSES)[number], number>;

export interface SkinMasks extends RegionPlanes {
  /** Skin weight with eyes, brows, lips, nostrils and hair removed, feathered. */
  skin: Plane;
  /** Eyelid openings of the selected face. */
  eye: Plane;
  /** Band under the eyes of the selected face. */
  circles: Plane;
  /** Inner lips of the selected face, empty when the mouth is closed. */
  teeth: Plane;
  /** Selected face width as a fraction of the image width, 0 when there is no face. */
  faceWidth: number;
  mouthOpen: boolean;
}

/** All lengths below are fractions of the selected face's width, so the edge looks the same at every picture size and face size. */
/** How far the forehead part of the face outline is lifted: the outline's top landmarks sit below the hairline, and a straight cut there showed. */
const FOREHEAD_REACH = 0.2;
/** Blur radius of the face outline. Where the outline reaches past the skin the segmentation (and its hair term) still cuts, so this cannot spread into hair or background. */
const OUTLINE_FEATHER = 0.05;
/** Sideways growth of the outline, to make up for the weight the wider feather takes from the cheeks. */
const OUTLINE_GROW = 1.05;
/** Share of the change that continues onto the neck, how far below the jaw it may reach, and how softly it ends. */
const NECK_LINK = 0.5;
const NECK_DROP = 0.3;
const NECK_FEATHER = 0.12;
/** The link only counts in a column under the chin: full inside NECK_HALF_WIDTH either side of the face's middle line, gone NECK_COLUMN_FEATHER further out (all in face widths). A hand or an arm beside the chin stays out. */
const NECK_HALF_WIDTH = 0.3;
const NECK_COLUMN_FEATHER = 0.15;

const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };

/** Skin probability from the segmentation, minus hair. Face and hair come from the selected face's sampler; the body stays global. */
function segmentSkin(sample: ClassSampler, mask: SegmentationMasks, plane: Plane, includeBody: boolean): void {
  const { width, height, data } = plane;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const u = (x + 0.5) / width;
    const v = (y + 0.5) / height;
    const face = sample(CLASS.faceSkin, u, v);
    const skin = includeBody ? Math.max(face, sampleClass(mask, CLASS.bodySkin, u, v)) : face;
    const hair = sample(CLASS.hair, u, v);
    data[y * width + x] = smooth((skin - 0.3) / 0.4) * (1 - smooth((hair - 0.25) / 0.4));
  }
}

function visibleFeatures(sample: ClassSampler, width: number, height: number): Plane {
  const plane = newPlane(width, height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const u = (x + 0.5) / width;
    const v = (y + 0.5) / height;
    const covered = Math.max(sample(CLASS.hair, u, v), sample(CLASS.bodySkin, u, v),
      sample(CLASS.clothes, u, v), sample(CLASS.others, u, v));
    plane.data[y * width + x] = 1 - smooth((covered - 0.3) / 0.4);
  }
  return plane;
}

function cheekBand(face: readonly Landmark[], width: number, height: number): ReturnType<typeof ring>[] {
  const bands: ReturnType<typeof ring>[] = [];
  const t = topologyForPoints(face);
  for (const [outer, inner, lower] of [0, 1].map((s) => [t.eyeInner[s], t.eyeOuter[s], t.eyeLowerRow[s]] as const)) {
    const a = face[outer];
    const b = face[inner];
    const w = Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
    const dropTop = 0.12 * w;
    const dropBottom = 0.75 * w;
    const pts = [a, ...lower.map((i) => face[i]), b].map((p) => ({ x: p.x * width, y: p.y * height }));
    bands.push([
      ...pts.map((p) => ({ x: p.x, y: p.y + dropTop })),
      ...[...pts].reverse().map((p) => ({ x: p.x, y: p.y + dropBottom })),
    ]);
  }
  return bands;
}

function protect(plane: Plane, face: readonly Landmark[], feather: number): void {
  const { width, height } = plane;
  const hole = newPlane(width, height);
  const rings = ringsOf(face);
  for (const eye of [rings.eyes[1], rings.eyes[0]]) fillPolygon(hole, grow(ring(face, eye, width, height), 1.3, 1.9));
  for (const brow of [rings.brows[1], rings.brows[0]]) fillPolygon(hole, grow(ring(face, brow, width, height), 1.08, 1.5));
  fillPolygon(hole, grow(ring(face, rings.lipsOuter, width, height), 1.12, 1.25));
  const fw = faceWidth(face) * width;
  for (const index of rings.nostrils) fillDisc(hole, { x: face[index].x * width, y: face[index].y * height }, fw * 0.045);
  blurPlane(hole, feather);
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] *= 1 - smooth(hole.data[i] / 0.6);
}

export interface SkinMaskOptions {
  /** Continue the skin weight onto the neck below the jaw (scope "face" only). Default true. */
  neck?: boolean;
  /**
   * "wide" (default) lifts the outline to the hairline and feathers it by the face width (scope "face" only).
   * "legacy" keeps the landmark oval, for a consumer whose own region ends at the landmarks' bounding box (the texture pack).
   */
  outline?: "wide" | "legacy";
}

/** The face frame in pixels: centre, the direction up the face and how far the outline reaches along it each way. */
function outlineFrame(face: readonly Landmark[], points: readonly Pt[], width: number, height: number) {
  const ends = topologyForPoints(face).widthEnds;
  const a = { x: face[ends[0]].x * width, y: face[ends[0]].y * height };
  const b = { x: face[ends[1]].x * width, y: face[ends[1]].y * height };
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const up = { x: (b.y - a.y) / length, y: -(b.x - a.x) / length };
  const centre = { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length };
  const along = points.map((p) => (p.x - centre.x) * up.x + (p.y - centre.y) * up.y);
  return { up, centre, length, along, top: Math.max(...along) || 1, bottom: Math.min(...along) || -1 };
}

/** Moves the upper part of the outline up the face, more the higher the point is. */
function liftForehead(face: readonly Landmark[], outline: readonly Pt[], width: number, height: number): Pt[] {
  const { up, length, along, top } = outlineFrame(face, outline, width, height);
  return outline.map((p, i) => {
    const lift = Math.max(0, along[i] / top) * FOREHEAD_REACH * length;
    return { x: p.x + up.x * lift, y: p.y + up.y * lift };
  });
}

/** The face outline as a weight plane: the landmark oval grown sideways by `sideways`, optionally lifted to the hairline, blurred by `blur` pixels. */
function outlineWeight(face: readonly Landmark[], sideways: number, lift: boolean, blur: number, width: number, height: number): Plane {
  const plane = newPlane(width, height);
  const oval = grow(ring(face, ringsOf(face).faceOval, width, height), sideways, 1.0);
  fillPolygon(plane, lift ? liftForehead(face, oval, width, height) : oval);
  blurPlane(plane, blur);
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] = Math.min(1, plane.data[i] * 1.5);
  return plane;
}

/** 1 where there is no hair, falling to 0 as soon as the segmentation shows some (stricter than the skin term), so what the wider outline and the neck add stops short of hair. */
function hairFreePlane(sample: ClassSampler, width: number, height: number): Plane {
  const plane = newPlane(width, height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    plane.data[y * width + x] = 1 - smooth((sample(CLASS.hair, (x + 0.5) / width, (y + 0.5) / height) - 0.1) / 0.3);
  }
  return plane;
}

/** 1 outside every other face's landmark oval (grown a little and feathered like the legacy outline), falling to 0 inside, so the wider outline of the selected face never reaches a neighbour's cheek. */
function awayFromOtherFaces(faces: readonly (readonly Landmark[])[], selected: number, feather: number, width: number, height: number): Plane | null {
  const others = faces.filter((_, i) => i !== selected);
  if (others.length === 0) return null;
  const plane = newPlane(width, height);
  for (const other of others) fillPolygon(plane, grow(ring(other, ringsOf(other).faceOval, width, height), 1.02, 1.0));
  blurPlane(plane, feather);
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] = 1 - Math.min(1, plane.data[i] * 1.5);
  return plane;
}

/** Multiplies the skin plane by the face outline (scope "face"); returns the hair-free plane the neck link reuses. */
function applyOutline(
  skin: Plane, face: readonly Landmark[], faces: readonly (readonly Landmark[])[], selected: number, sample: ClassSampler,
  options: SkinMaskOptions, fw: number, feather: number,
): Plane {
  const { width, height } = skin;
  const legacy = outlineWeight(face, 1.02, false, feather, width, height);
  const hairFree = hairFreePlane(sample, width, height);
  const wide = options.outline === "legacy" ? null : outlineWeight(face, OUTLINE_GROW, true, Math.max(1, fw * OUTLINE_FEATHER), width, height);
  const apart = wide ? awayFromOtherFaces(faces, selected, feather, width, height) : null;
  for (let i = 0; i < legacy.data.length; i += 1) {
    const extra = wide ? wide.data[i] * hairFree.data[i] * (apart ? apart.data[i] : 1) : 0;
    skin.data[i] *= Math.max(legacy.data[i], extra);
  }
  return hairFree;
}

/** The band under the jaw: the jaw polygon dropped by NECK_DROP, blurred, kept out of the face oval and inside the neck column. */
function neckBand(face: readonly Landmark[], fw: number, width: number, height: number): Plane | null {
  const outline = ring(face, ringsOf(face).faceOval, width, height);
  const { up, centre, along, bottom } = outlineFrame(face, outline, width, height);
  const jaw = outline.filter((_, i) => along[i] < bottom * 0.4);
  if (jaw.length < 3) return null;
  const drop = fw * NECK_DROP;
  const band = newPlane(width, height);
  fillPolygon(band, [...jaw, ...[...jaw].reverse().map((p) => ({ x: p.x - up.x * drop, y: p.y - up.y * drop }))]);
  blurPlane(band, Math.max(1, fw * NECK_FEATHER));
  const inside = outlineWeight(face, 1.0, false, Math.max(1, fw * 0.02), width, height);
  const right = { x: -up.y, y: up.x };
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = y * width + x;
    const side = Math.abs((x + 0.5 - centre.x) * right.x + (y + 0.5 - centre.y) * right.y);
    const column = 1 - smooth((side - NECK_HALF_WIDTH * fw) / (NECK_COLUMN_FEATHER * fw));
    band.data[i] = Math.min(1, band.data[i] * 1.5) * (1 - inside.data[i]) * column;
  }
  return band;
}

/** Continues the skin weight onto the neck below the jaw, bodySkin only, never above NECK_LINK. Only the column under the chin counts, so a hand beside or in front of the face gets nothing. */
function linkNeck(skin: Plane, face: readonly Landmark[], hairFree: Plane, mask: SegmentationMasks, fw: number): void {
  const { width, height } = skin;
  const band = neckBand(face, fw, width, height);
  if (!band) return;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = y * width + x;
    if (band.data[i] <= 0.001) continue;
    const body = smooth((sampleClass(mask, CLASS.bodySkin, (x + 0.5) / width, (y + 0.5) / height) - 0.3) / 0.4) * hairFree.data[i];
    skin.data[i] = Math.max(skin.data[i], NECK_LINK * band.data[i] * body);
  }
}

/**
 * Builds the four weight planes on a width x height grid. For scope "face" only the selected face's oval
 * counts, lifted to the hairline and carried onto the neck at NECK_LINK strength (options.neck false leaves the neck out and
 * options.outline "legacy" keeps the landmark oval, which the texture pack wants because its region ends at the landmarks' box);
 * for "all" every skin pixel of the segmentation does.
 * Protected parts are removed from both.
 */
export function buildSkinMasks(
  detection: DetectionResult | null, selected: number, scope: SkinScope, width: number, height: number, options: SkinMaskOptions = {},
): SkinMasks {
  const out: SkinMasks = {
    skin: newPlane(width, height), eye: newPlane(width, height), circles: newPlane(width, height),
    teeth: newPlane(width, height), faceWidth: 0, mouthOpen: false,
    forehead: newPlane(width, height), glabella: newPlane(width, height), crow: newPlane(width, height),
    smile: newPlane(width, height), marionette: newPlane(width, height), lips: newPlane(width, height),
    iris: newPlane(width, height), whites: newPlane(width, height),
  };
  const faces = detection?.faces ?? [];
  const face = faces[selected];
  const segmentation = detection?.segmentation;
  if (!detection || !face || !segmentation) return out;
  out.faceWidth = faceWidth(face);
  const fw = out.faceWidth * width;
  const feather = Math.max(1, fw * 0.025);
  const sample = createClassSampler(detection, selected);
  let hairFree: Plane = newPlane(width, height);
  segmentSkin(sample, segmentation, out.skin, scope === "all");
  blurPlane(out.skin, Math.max(1, fw * 0.02));
  if (scope === "face") hairFree = applyOutline(out.skin, face, faces, selected, sample, options, fw, feather);
  const open = { ...out.skin, data: out.skin.data.slice() };
  for (const other of scope === "all" ? faces : [face]) protect(out.skin, other, feather);
  if (scope === "face" && options.neck !== false) linkNeck(out.skin, face, hairFree, segmentation, fw);
  const eyeRings = ringsOf(face).eyes;
  for (const eye of [eyeRings[1], eyeRings[0]]) fillPolygon(out.eye, grow(ring(face, eye, width, height), 0.98, 0.9));
  blurPlane(out.eye, Math.max(1, fw * 0.004));
  for (const band of cheekBand(face, width, height)) fillPolygon(out.circles, band);
  blurPlane(out.circles, feather * 1.5);
  for (let i = 0; i < out.circles.data.length; i += 1) out.circles.data[i] *= Math.min(1, out.skin.data[i] * 2);
  out.mouthOpen = mouthOpen(face, detection);
  const visible = visibleFeatures(sample, width, height);
  Object.assign(out, buildRegions(face, open, visible, width, height));
  if (out.mouthOpen) {
    fillPolygon(out.teeth, grow(ring(face, ringsOf(face).lipsInner, width, height), 0.92, 0.85));
    blurPlane(out.teeth, Math.max(1, fw * 0.003));
  }
  for (const feature of [out.eye, out.iris, out.whites, out.teeth]) {
    for (let i = 0; i < feature.data.length; i += 1) feature.data[i] *= visible.data[i];
  }
  return out;
}
