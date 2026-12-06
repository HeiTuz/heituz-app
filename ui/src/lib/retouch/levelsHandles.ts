import { GAMMA_MAX, GAMMA_MIN, MIN_LEVEL_GAP, type LevelsParams } from "./recipe";

export type InputHandle = "black" | "mid" | "white";
export type OutputHandle = "outBlack" | "outWhite";

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Where the midtone handle sits: the input that lands on 50% output, as a 0..1 track position. */
export function midPosition(levels: LevelsParams): number {
  return levels.inBlack + (levels.inWhite - levels.inBlack) * 0.5 ** levels.gamma;
}

/** Inverse of midPosition for a pointer position along the track. */
export function gammaFromPosition(levels: LevelsParams, position: number): number {
  const span = Math.max(levels.inWhite - levels.inBlack, 1e-6);
  const fraction = clamp((position - levels.inBlack) / span, 1e-6, 1 - 1e-6);
  return clamp(Math.log2(1 / fraction), GAMMA_MIN, GAMMA_MAX);
}

export function moveInputHandle(levels: LevelsParams, handle: InputHandle, position: number): Partial<LevelsParams> {
  if (handle === "black") return { inBlack: clamp(position, 0, levels.inWhite - MIN_LEVEL_GAP) };
  if (handle === "white") return { inWhite: clamp(position, levels.inBlack + MIN_LEVEL_GAP, 1) };
  return { gamma: gammaFromPosition(levels, position) };
}

export function moveOutputHandle(levels: LevelsParams, handle: OutputHandle, position: number): Partial<LevelsParams> {
  return handle === "outBlack"
    ? { outBlack: clamp(position, 0, levels.outWhite - MIN_LEVEL_GAP) }
    : { outWhite: clamp(position, levels.outBlack + MIN_LEVEL_GAP, 1) };
}
