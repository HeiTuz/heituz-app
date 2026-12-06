import { SELECTIVE_CHANNELS, type GradeParams } from "./gradeRecipe";
import type { Rgb3 } from "./gradeColor";
import { makeCalibrationStage } from "./gradeCalibration";
import { makeGradingStage } from "./gradeGrading";
import { makeHslStage } from "./gradeHsl";
import { makeBleachStage, makeMonoStage, makeSplitStage } from "./gradeToning";

export type GradeStage = (c: Rgb3) => void;

const keep = (stages: (GradeStage | null)[]): GradeStage[] => stages.filter((s): s is GradeStage => s !== null);

/** True when the nine-channel selective stage (version 2) has something to do and runs as a shader. */
export function directSelective(grade: GradeParams): boolean {
  return grade.selective.version === 2 && SELECTIVE_CHANNELS.some((ch) => {
    const a = grade.selective.channels[ch];
    return a.c || a.m || a.y || a.k;
  });
}

/** Stages that run before selective color (HSL, grading). */
export const preStages = (g: GradeParams): GradeStage[] => keep([makeHslStage(g), makeGradingStage(g)]);
/** Stages that run after selective color (calibration, toning); the filter follows them. */
export const postStages = (g: GradeParams): GradeStage[] => keep([makeCalibrationStage(g), makeSplitStage(g), makeMonoStage(g), makeBleachStage(g)]);

/** Only the parameters a lattice depends on, so moving a selective slider never re-bakes them. */
export const preKey = (g: GradeParams): string => JSON.stringify([g.hsl, g.grading]);
export const postKey = (g: GradeParams): string => JSON.stringify([g.calibration, g.toning]);

/** CMYK per channel in SELECTIVE_CHANNELS order, as fractions. */
export function selectiveUniform(g: GradeParams): Float32Array<ArrayBuffer> {
  const data: Float32Array<ArrayBuffer> = new Float32Array(SELECTIVE_CHANNELS.length * 4);
  SELECTIVE_CHANNELS.forEach((ch, i) => {
    const a = g.selective.channels[ch];
    data.set([a.c / 100, a.m / 100, a.y / 100, a.k / 100], i * 4);
  });
  return data;
}

/** RGBA float lattice, layer = B, row = G, col = R, after running the stages in order. */
export function bakeStages(stages: readonly GradeStage[], size: number): Float32Array {
  const data = new Float32Array(size * size * size * 4);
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
