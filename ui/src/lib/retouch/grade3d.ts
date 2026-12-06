import { isGradeNeutral, type GradeParams } from "./gradeRecipe";
import { makeCalibrationStage } from "./gradeCalibration";
import { makeGradingStage } from "./gradeGrading";
import { makeHslStage } from "./gradeHsl";
import { makeSelectiveStage } from "./gradeSelective";
import { makeBleachStage, makeMonoStage, makeSplitStage } from "./gradeToning";
import type { Rgb3 } from "./gradeColor";

export { DEFAULT_GRADE, normalizeGrade, isGradeNeutral } from "./gradeRecipe";
export type { GradeParams } from "./gradeRecipe";

export const GRADE_SIZE = 64;

type Stage = (c: Rgb3) => void;

export function buildGradeStages(grade: GradeParams): Stage[] {
  const stages = [
    makeHslStage(grade),
    makeGradingStage(grade),
    makeSelectiveStage(grade),
    makeCalibrationStage(grade),
    makeSplitStage(grade),
    makeMonoStage(grade),
    makeBleachStage(grade),
  ];
  return stages.filter((s): s is Stage => s !== null);
}

export function applyGradePixel(srgb: Rgb3, grade: GradeParams): Rgb3 {
  const out: Rgb3 = [srgb[0], srgb[1], srgb[2]];
  if (isGradeNeutral(grade)) return out;
  for (const stage of buildGradeStages(grade)) stage(out);
  return out;
}

/** RGBA float lattice, layer = B, row = G, col = R; alpha = 1. */
export function bakeGradeTexture(grade: GradeParams, size: number = GRADE_SIZE): Float32Array {
  const data = new Float32Array(size * size * size * 4);
  const stages = isGradeNeutral(grade) ? [] : buildGradeStages(grade);
  const scale = 1 / (size - 1);
  const px: Rgb3 = [0, 0, 0];
  let o = 0;
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        px[0] = r * scale;
        px[1] = g * scale;
        px[2] = b * scale;
        for (const stage of stages) stage(px);
        data[o] = px[0];
        data[o + 1] = px[1];
        data[o + 2] = px[2];
        data[o + 3] = 1;
        o += 4;
      }
    }
  }
  return data;
}

