import { CALIBRATION_PRIMARIES, type GradeParams } from "./gradeRecipe";
import { clamp01, gradeLuma, hsvToRgb, rgbToHsl, type Rgb3 } from "./gradeColor";

export const CALIBRATION_MAX_HUE_SHIFT = 30;
const PRIMARIES: Rgb3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export function calibrationMatrix(grade: GradeParams): number[] {
  const columns = CALIBRATION_PRIMARIES.map((name, i) => {
    const adj = grade.calibration[name];
    const p = PRIMARIES[i];
    const hue = rgbToHsl(p[0], p[1], p[2], [0, 0, 0])[0] + (adj.hue * CALIBRATION_MAX_HUE_SHIFT) / 100;
    const rotated = hsvToRgb(hue, 1, 1, [0, 0, 0]);
    const y = gradeLuma(rotated[0], rotated[1], rotated[2]);
    return rotated.map((value) => y + (value - y) * (1 + adj.sat / 100));
  });
  const m = new Array<number>(9);
  for (let row = 0; row < 3; row += 1) {
    const sum = columns[0][row] + columns[1][row] + columns[2][row];
    for (let col = 0; col < 3; col += 1) m[row * 3 + col] = sum > 1e-9 ? columns[col][row] / sum : col === row ? 1 : 0;
  }
  return m;
}

export function makeCalibrationStage(grade: GradeParams): ((c: Rgb3) => void) | null {
  if (CALIBRATION_PRIMARIES.every((p) => !grade.calibration[p].hue && !grade.calibration[p].sat)) return null;
  const m = calibrationMatrix(grade);
  return (c) => {
    const r = c[0];
    const g = c[1];
    const b = c[2];
    c[0] = clamp01(m[0] * r + m[1] * g + m[2] * b);
    c[1] = clamp01(m[3] * r + m[4] * g + m[5] * b);
    c[2] = clamp01(m[6] * r + m[7] * g + m[8] * b);
  };
}

