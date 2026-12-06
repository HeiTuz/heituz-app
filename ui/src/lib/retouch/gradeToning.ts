import type { GradeParams } from "./gradeRecipe";
import { clamp01, gradeLuma, hsvToRgb, smoothstep, type Rgb3 } from "./gradeColor";

const SPLIT_STRENGTH = 0.5;
const BALANCE_RANGE = 0.5;

function tintOffset(hue: number): Rgb3 {
  const t = hsvToRgb(hue, 1, 1, [0, 0, 0]);
  const y = gradeLuma(t[0], t[1], t[2]);
  return [t[0] - y, t[1] - y, t[2] - y];
}

export function makeSplitStage(grade: GradeParams): ((c: Rgb3) => void) | null {
  const s = grade.toning.split;
  if (!s.highlightSat && !s.shadowSat) return null;
  const hi = tintOffset(s.highlightHue);
  const sh = tintOffset(s.shadowHue);
  const shift = (s.balance / 100) * BALANCE_RANGE;
  return (c) => {
    const hw = smoothstep(0, 1, clamp01(gradeLuma(c[0], c[1], c[2]) + shift));
    const kh = hw * (s.highlightSat / 100) * SPLIT_STRENGTH;
    const ks = (1 - hw) * (s.shadowSat / 100) * SPLIT_STRENGTH;
    c[0] = clamp01(c[0] + hi[0] * kh + sh[0] * ks);
    c[1] = clamp01(c[1] + hi[1] * kh + sh[1] * ks);
    c[2] = clamp01(c[2] + hi[2] * kh + sh[2] * ks);
  };
}

export function makeMonoStage(grade: GradeParams): ((c: Rgb3) => void) | null {
  const m = grade.toning.mono;
  if (!m.amount) return null;
  const hue = hsvToRgb(m.hue, 1, 1, [0, 0, 0]);
  const k = m.sat / 100;
  const color = hue.map((v) => 1 + (v - 1) * k);
  const norm = 1 / gradeLuma(color[0], color[1], color[2]);
  const a = m.amount / 100;
  return (c) => {
    const y = gradeLuma(c[0], c[1], c[2]) * norm;
    for (let i = 0; i < 3; i += 1) c[i] = clamp01(c[i] + (clamp01(y * color[i]) - c[i]) * a);
  };
}

export function makeBleachStage(grade: GradeParams): ((c: Rgb3) => void) | null {
  const a = grade.toning.bleach.amount / 100;
  if (!a) return null;
  return (c) => {
    const y = gradeLuma(c[0], c[1], c[2]);
    for (let i = 0; i < 3; i += 1) {
      const base = c[i];
      const overlay = y < 0.5 ? 2 * y * base : 1 - 2 * (1 - y) * (1 - base);
      c[i] = clamp01(base + (overlay - base) * a);
    }
  };
}

