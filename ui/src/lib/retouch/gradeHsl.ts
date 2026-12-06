import { HSL_BANDS, HSL_BAND_CENTERS, type GradeParams, type HslBand } from "./gradeRecipe";
import { clamp01, hslToRgb, rgbToHsl, smoothstep, type Rgb3 } from "./gradeColor";

export const HSL_HALF_WIDTH = 30;
export const HSL_MAX_HUE_SHIFT = 30;
const LOW_CHROMA_START = 0.02;
const LOW_CHROMA_FULL = 0.2;

export function bandWeight(hue: number, band: HslBand): number {
  let d = Math.abs(hue - HSL_BAND_CENTERS[band]) % 360;
  if (d > 180) d = 360 - d;
  return d >= HSL_HALF_WIDTH ? 0 : 0.5 * (1 + Math.cos((Math.PI * d) / HSL_HALF_WIDTH));
}

export function makeHslStage(grade: GradeParams): ((c: Rgb3) => void) | null {
  const active = HSL_BANDS.filter((b) => grade.hsl[b].hue || grade.hsl[b].sat || grade.hsl[b].lum);
  if (active.length === 0) return null;
  const scratch: Rgb3 = [0, 0, 0];
  return (c) => {
    const chroma = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
    const suppress = smoothstep(LOW_CHROMA_START, LOW_CHROMA_FULL, chroma);
    if (suppress === 0) return;
    const hsl = rgbToHsl(c[0], c[1], c[2], scratch);
    let dh = 0;
    let ds = 0;
    let dl = 0;
    let total = 0;
    for (const band of active) {
      const w = bandWeight(hsl[0], band) * suppress;
      if (w === 0) continue;
      const a = grade.hsl[band];
      dh += (w * a.hue * HSL_MAX_HUE_SHIFT) / 100;
      ds += (w * a.sat) / 100;
      dl += (w * a.lum) / 100;
      total += w;
    }
    if (total === 0) return;
    const s = hsl[1] * (1 + ds);
    const l = hsl[2] * (1 + dl);
    hslToRgb(hsl[0] + dh, clamp01(s), clamp01(l), c);
    c[0] = clamp01(c[0]);
    c[1] = clamp01(c[1]);
    c[2] = clamp01(c[2]);
  };
}

