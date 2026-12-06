import { GRADE_ZONES, type GradeParams, type GradeZone } from "./gradeRecipe";
import { clamp01, gradeLuma, hsvToRgb, smoothstep, type Rgb3 } from "./gradeColor";

const TINT_STRENGTH = 0.5;
const LUMA_STRENGTH = 0.3;
const SHADOW_EDGE = 0.33;
const HIGHLIGHT_EDGE = 0.67;
const BALANCE_RANGE = 0.25;

export function zoneWeights(y: number, balance: number, blending: number, out: Rgb3): Rgb3 {
  const shift = (balance / 100) * BALANCE_RANGE;
  const width = 0.02 + 0.2 * (blending / 100);
  const shadows = 1 - smoothstep(SHADOW_EDGE + shift - width, SHADOW_EDGE + shift + width, y);
  const highlights = smoothstep(HIGHLIGHT_EDGE + shift - width, HIGHLIGHT_EDGE + shift + width, y);
  out[0] = shadows;
  out[1] = Math.max(0, 1 - shadows - highlights);
  out[2] = highlights;
  return out;
}

export function makeGradingStage(grade: GradeParams): ((c: Rgb3) => void) | null {
  const zones = GRADE_ZONES.filter((z) => grade.grading[z].sat || grade.grading[z].luma);
  if (zones.length === 0) return null;
  const tints = new Map<GradeZone, Rgb3>();
  for (const z of zones) {
    const t = hsvToRgb(grade.grading[z].hue, 1, 1, [0, 0, 0]);
    const y = gradeLuma(t[0], t[1], t[2]);
    tints.set(z, [t[0] - y, t[1] - y, t[2] - y]);
  }
  const w: Rgb3 = [0, 0, 0];
  return (c) => {
    zoneWeights(gradeLuma(c[0], c[1], c[2]), grade.grading.balance, grade.grading.blending, w);
    let r = c[0];
    let g = c[1];
    let b = c[2];
    for (const z of zones) {
      const zw = z === "global" ? 1 : z === "shadows" ? w[0] : z === "midtones" ? w[1] : w[2];
      if (zw === 0) continue;
      const p = grade.grading[z];
      const tint = tints.get(z) as Rgb3;
      const k = zw * (p.sat / 100) * TINT_STRENGTH;
      const l = zw * (p.luma / 100) * LUMA_STRENGTH;
      r += tint[0] * k + l;
      g += tint[1] * k + l;
      b += tint[2] * k + l;
    }
    c[0] = clamp01(r);
    c[1] = clamp01(g);
    c[2] = clamp01(b);
  };
}

