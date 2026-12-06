import { LUMA } from "./colorMath";
import type { DetectionResult } from "./detectTypes";
import type { Plane } from "./skinGeometry";
import { buildSkinMasks, type SkinMasks } from "./skinMask";
import type { Rgb } from "./skinMath";
import type { SkinAdjustment, SkinScope } from "./skinRecipe";
import { autoFixSpots, detectBlemishes, rasterFix, type FixSpot, type RgbaImage, type SpotCandidate } from "./skinSpots";
import type { SkinTexturePack } from "./skinTexturePack";

/** What the GPU skin pass needs: RGBA8 planes on the analysis grid (image space, row 0 at the top) and a few scalars. */
export interface SkinPack {
  texture?: SkinTexturePack;
  width: number;
  height: number;
  /** r skin, g eyes, b dark circles, a teeth. */
  mask: Uint8Array;
  /** r forehead, g glabella, b crow's feet, a smile lines. */
  mask2: Uint8Array;
  /** r marionette lines, g lips, b iris, a eye whites. */
  mask3: Uint8Array;
  /** rgb replacement colour, a replacement weight. */
  fix: Uint8Array;
  faceWidth: number;
  mean: Rgb;
  circleRatio: number;
  mouthOpen: boolean;
}

/** Everything that does not change while a slider moves: it depends on the face, the scope and the picture. */
export interface SkinBase {
  raw: RgbaImage;
  masks: SkinMasks;
  mask: Uint8Array;
  mask2: Uint8Array;
  mask3: Uint8Array;
  candidates: SpotCandidate[];
  mean: Rgb;
  circleRatio: number;
}

const luma = (r: number, g: number, b: number) => r * LUMA[0] + g * LUMA[1] + b * LUMA[2];

function referenceTone(raw: RgbaImage, masks: SkinMasks): { mean: Rgb; circleRatio: number } {
  const sum = [0, 0, 0];
  let weight = 0;
  let band = 0;
  let bandWeight = 0;
  for (let i = 0; i < masks.skin.data.length; i += 1) {
    const r = raw.data[i * 4] / 255;
    const g = raw.data[i * 4 + 1] / 255;
    const b = raw.data[i * 4 + 2] / 255;
    const s = masks.skin.data[i];
    if (s > 0.6) { sum[0] += r; sum[1] += g; sum[2] += b; weight += 1; }
    const c = masks.circles.data[i];
    if (c > 0.3) { band += luma(r, g, b) * c; bandWeight += c; }
  }
  const mean: Rgb = weight ? [sum[0] / weight, sum[1] / weight, sum[2] / weight] : [0.5, 0.5, 0.5];
  const bandLuma = bandWeight ? band / bandWeight : luma(...mean);
  return { mean, circleRatio: Math.max(0.06, Math.min(0.6, luma(...mean) / Math.max(0.05, bandLuma) - 1)) };
}

function packPlanes(planes: readonly Plane[], count: number): Uint8Array {
  const out = new Uint8Array(count * 4);
  for (let i = 0; i < count; i += 1) planes.forEach((plane, k) => { out[i * 4 + k] = Math.round(plane.data[i] * 255); });
  return out;
}

export function buildSkinBase(
  detection: DetectionResult | null, raw: RgbaImage, selected: number, scope: SkinScope,
): SkinBase {
  const masks = buildSkinMasks(detection, selected, scope, raw.width, raw.height);
  const count = raw.width * raw.height;
  const mask = packPlanes([masks.skin, masks.eye, masks.circles, masks.teeth], count);
  const mask2 = packPlanes([masks.forehead, masks.glabella, masks.crow, masks.smile], count);
  const mask3 = packPlanes([masks.marionette, masks.lips, masks.iris, masks.whites], count);
  const candidates = masks.faceWidth > 0 ? detectBlemishes(raw, masks.skin, masks.faceWidth * raw.width) : [];
  return { raw, masks, mask, mask2, mask3, candidates, ...referenceTone(raw, masks) };
}

/** The brush spots are stored as image fractions; the radius is a fraction of the image width. */
export function manualFixSpots(skin: SkinAdjustment, width: number, height: number): FixSpot[] {
  return skin.spots.flat().map((s) => ({ x: s.x * width, y: s.y * height, r: Math.max(1.2, s.r * width), weight: 1 }));
}

export function composeSkinPack(base: SkinBase, skin: SkinAdjustment, texture?: SkinTexturePack | null): SkinPack {
  const { raw, masks } = base;
  const spots = [
    ...autoFixSpots(base.candidates, skin.acne, "acne"), ...autoFixSpots(base.candidates, skin.freckle, "freckle"),
    ...autoFixSpots(base.candidates, skin.mole, "mole"), ...manualFixSpots(skin, raw.width, raw.height),
  ];
  return {
    ...(texture ? { texture } : {}),
    width: raw.width, height: raw.height, mask: base.mask, mask2: base.mask2, mask3: base.mask3, fix: rasterFix(raw, spots),
    faceWidth: masks.faceWidth, mean: base.mean, circleRatio: base.circleRatio, mouthOpen: masks.mouthOpen,
  };
}
