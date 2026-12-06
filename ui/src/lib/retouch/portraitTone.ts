import type { DetectionResult } from "./detectTypes";
import { faceWidth, newPlane, ringsOf, type Plane, type Pt } from "./skinGeometry";
import { buildSkinMasks } from "./skinMask";
import { smoothstep, type Rgb } from "./skinMath";
import { LUMA } from "./colorMath";
import { MAX_FACE_INDEX, type FaceAdjustment, type OtherFaces } from "./faceKeys";

/** Independent portrait tone sliders. cheekPlump, foreheadPlump and faceHighlight run 0..100, smile -100..100. */
export interface PortraitToneParams {
  cheekPlump: number;
  foreheadPlump: number;
  smile: number;
  faceHighlight: number;
  selected: number;
}

export const DEFAULT_PORTRAIT_TONE: PortraitToneParams = { cheekPlump: 0, foreheadPlump: 0, smile: 0, faceHighlight: 0, selected: 0 };

/** Largest gain change of the volume shading at slider 100 (cheek and forehead). */
export const VOLUME_GAIN = 0.14;
/** Largest gain change around the mouth at smile +-100. */
export const SMILE_GAIN = 0.1;
/** Largest lift of bright skin at highlight 100. */
export const HIGHLIGHT_GAIN = 0.35;
/** Luma range where the highlight fades in: only bright skin is touched. */
export const HIGHLIGHT_LOW = 0.5;
export const HIGHLIGHT_HIGH = 0.85;
/** A brightening never pushes a pixel past this ceiling (or past its own max channel when that is already higher). */
export const CLIP_CEILING = 0.98;
/** Longest side of the mask grid. The shading is low frequency; the skin gate is feathered. */
export const PORTRAIT_GRID = 768;

export interface PortraitWeights {
  /** Signed volume shape of the cheeks, -1..1 (centre lift, faint darker rim). */
  cheek: number;
  forehead: number;
  mouth: number;
  /** Skin gate 0..1: skin of the selected face without eyes, brows, lips, nostrils and hair. */
  skin: number;
}

export interface PortraitMasks {
  width: number;
  height: number;
  cheek: Plane;
  forehead: Plane;
  mouth: Plane;
  skin: Plane;
}

export function portraitActive(p: PortraitToneParams): boolean {
  return p.cheekPlump !== 0 || p.foreheadPlump !== 0 || p.smile !== 0 || p.faceHighlight !== 0;
}

/**
 * The tone parameters of every face that has a tone value: the selected face (`face`) and each face of `otherFaces`, lowest
 * face index first, so the list (and the order the passes run in) does not depend on which face is selected. A stale
 * otherFaces entry for the selected index is ignored (`face` owns it) and so is an index outside 0..MAX_FACE_INDEX. Faces
 * without a tone value are left out: they get no pass.
 */
export function portraitFaces(face: FaceAdjustment, otherFaces?: OtherFaces): PortraitToneParams[] {
  const out: PortraitToneParams[] = [];
  const add = (adjustment: FaceAdjustment, index: number) => {
    if (!Number.isInteger(index) || index < 0 || index > MAX_FACE_INDEX) return;
    const { cheekPlump, foreheadPlump, smile, faceHighlight } = adjustment.values;
    const params = { cheekPlump, foreheadPlump, smile, faceHighlight, selected: index };
    if (portraitActive(params)) out.push(params);
  };
  add(face, face.selected);
  for (const [name, other] of Object.entries(otherFaces ?? {})) {
    if (Number(name) !== face.selected) add(other, Number(name));
  }
  return out.sort((a, b) => a.selected - b.selected);
}

/** Size of the mask grid for an image: the long side is PORTRAIT_GRID at most. */
export function portraitGrid(original: { width: number; height: number }): { width: number; height: number } {
  const scale = Math.min(1, PORTRAIT_GRID / Math.max(original.width, original.height, 1));
  return { width: Math.max(8, Math.round(original.width * scale)), height: Math.max(8, Math.round(original.height * scale)) };
}

/** Adds a smooth blob (centre 1, faint negative rim) of an ellipse to plane; the sum stays within -1..1 by clamping. */
function addBlob(plane: Plane, c: Pt, rx: number, ry: number, rim: number): void {
  const { width, height, data } = plane;
  const x0 = Math.max(0, Math.floor(c.x - rx * 3.6));
  const x1 = Math.min(width - 1, Math.ceil(c.x + rx * 3.6));
  const y0 = Math.max(0, Math.floor(c.y - ry * 3.6));
  const y1 = Math.min(height - 1, Math.ceil(c.y + ry * 3.6));
  for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
    const d2 = ((x + 0.5 - c.x) / rx) ** 2 + ((y + 0.5 - c.y) / ry) ** 2;
    const value = (1 + rim) * Math.exp(-2 * d2) - rim * Math.exp(-2 * d2 / 3.24);
    data[y * width + x] = Math.max(-1, Math.min(1, data[y * width + x] + value));
  }
}

const mean = (pts: readonly Pt[]): Pt => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });

/**
 * Builds the shading planes of the selected face on a width x height grid in source coordinates. Only the selected
 * face is described; the skin gate also removes eyes, brows, lips, nostrils, hair and everything outside its oval.
 * Without a face (or without the segmentation the skin gate needs) every plane stays 0.
 */
export function buildPortraitMask(detection: DetectionResult | null, selected: number, width: number, height: number): PortraitMasks {
  const out: PortraitMasks = { width, height, cheek: newPlane(width, height), forehead: newPlane(width, height), mouth: newPlane(width, height), skin: newPlane(width, height) };
  const face = detection?.faces?.[selected];
  if (!detection || !face || !detection.segmentation) return out;
  const px = (i: number): Pt => ({ x: face[i].x * width, y: face[i].y * height });
  const pts = (ids: readonly number[]) => ids.map(px);
  const fw = faceWidth(face) * width;
  const rings = ringsOf(face);
  const eyes = [mean(pts(rings.eyes[0])), mean(pts(rings.eyes[1]))];
  const mouth = mean(pts(rings.lipsOuter));
  const midX = (eyes[0].x + eyes[1].x) / 2;
  for (const eye of eyes) {
    const cx = eye.x + (eye.x - midX) * 0.3;
    addBlob(out.cheek, { x: cx, y: eye.y + 0.55 * (mouth.y - eye.y) }, fw * 0.17, fw * 0.15, 0.35);
  }
  const brow = mean([...pts(rings.brows[0]), ...pts(rings.brows[1])]);
  const top = px(rings.faceOval[0]);
  const gap = Math.max(fw * 0.12, brow.y - top.y);
  addBlob(out.forehead, { x: brow.x, y: brow.y - gap * 0.55 }, fw * 0.27, gap * 0.42, 0.35);
  addBlob(out.mouth, mouth, fw * 0.3, fw * 0.2, 0);
  out.skin = buildSkinMasks(detection, selected, "face", width, height).skin;
  return out;
}

/** RGBA8 layout read by the shader: R cheek and G forehead signed (128 = 0), B mouth, A skin gate. */
export function packPortraitMasks(masks: PortraitMasks): Uint8Array {
  const count = masks.width * masks.height;
  const data = new Uint8Array(count * 4);
  const signed = (v: number) => Math.round(128 + Math.max(-1, Math.min(1, v)) * 127);
  const unit = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  for (let i = 0; i < count; i += 1) {
    data[i * 4] = signed(masks.cheek.data[i]);
    data[i * 4 + 1] = signed(masks.forehead.data[i]);
    data[i * 4 + 2] = unit(masks.mouth.data[i]);
    data[i * 4 + 3] = unit(masks.skin.data[i]);
  }
  return data;
}

function lift(c: Rgb, gain: number): Rgb {
  if (gain === 1) return c;
  const top = Math.max(c[0], c[1], c[2], 1e-4);
  const g = gain > 1 ? Math.min(gain, Math.max(1, CLIP_CEILING / top)) : gain;
  return [c[0] * g, c[1] * g, c[2] * g];
}

/**
 * The GPU maths for one pixel (portraitShaders.ts mirrors it): a smooth gain from the cheek, forehead and mouth
 * weights (so fine skin texture is only scaled, never blurred), then a luma-gated highlight lift. All gains go through
 * the white-clip guard. Zero params return the input unchanged.
 */
export function portraitTonePixel(rgb: Rgb, w: PortraitWeights, p: PortraitToneParams): Rgb {
  if (!portraitActive(p)) return rgb;
  const skin = Math.max(0, Math.min(1, w.skin));
  const volume = ((p.cheekPlump / 100) * w.cheek + (p.foreheadPlump / 100) * w.forehead) * skin;
  const smile = (p.smile / 100) * w.mouth * skin;
  const shaded = lift(rgb, (1 + VOLUME_GAIN * volume) * (1 + SMILE_GAIN * smile));
  const luma = shaded[0] * LUMA[0] + shaded[1] * LUMA[1] + shaded[2] * LUMA[2];
  const light = (p.faceHighlight / 100) * skin * smoothstep(HIGHLIGHT_LOW, HIGHLIGHT_HIGH, luma);
  return lift(shaded, 1 + HIGHLIGHT_GAIN * light);
}
