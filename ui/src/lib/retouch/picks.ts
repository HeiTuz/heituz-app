import { luma, type Vec3 } from "./colorMath";
import { applyChannelTables, applyLevels, type TableChannel } from "./lutBake";
import { makeCurve } from "./monotoneSpline";
import {
  MIN_LEVEL_GAP,
  withCurve,
  withLevels,
  type CurveChannel,
  type CurvePoint,
  type LevelsChannel,
  type RetouchRecipe,
} from "./recipe";

/** Minimum x distance between curve points; also stops a pick from stacking on an existing one. */
export const MIN_POINT_GAP = 0.02;

const CHANNELS: readonly TableChannel[] = ["r", "g", "b"];
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * Eyedropper for the levels black or white point. `pixel` is the encoded colour before the
 * levels/curves stage. Picking on RGB aims every channel at its own value (removes a cast);
 * picking on a single channel only moves that channel.
 */
export function levelsFromPick(
  recipe: RetouchRecipe,
  channel: LevelsChannel,
  kind: "black" | "white",
  pixel: Vec3,
): RetouchRecipe {
  const targets: TableChannel[] = channel === "rgb" ? [...CHANNELS] : [channel];
  let next = recipe;
  for (const target of targets) {
    const value = clamp01(applyLevels(recipe.levels.rgb, pixel[CHANNELS.indexOf(target)]));
    const current = next.levels[target];
    next = withLevels(next, target, kind === "black"
      ? { inBlack: Math.min(value, current.inWhite - MIN_LEVEL_GAP) }
      : { inWhite: Math.max(value, current.inBlack + MIN_LEVEL_GAP) });
  }
  return next;
}

/** Tone of `pixel` as seen by one curve: its x on that curve and the y the curve gives now. */
export function curvePointFromPick(recipe: RetouchRecipe, channel: CurveChannel, pixel: Vec3): CurvePoint {
  const rgbCurve = makeCurve(recipe.curves.rgb);
  const leveled = CHANNELS.map((c, i) => applyLevels(recipe.levels[c], applyLevels(recipe.levels.rgb, pixel[i]))) as Vec3;
  let x: number;
  if (channel === "rgb") x = luma(leveled);
  else if (channel === "luma") {
    x = luma(CHANNELS.map((c, i) => applyChannelTables(recipe, c, pixel[i])));
  } else x = rgbCurve(leveled[CHANNELS.indexOf(channel)]);
  const point = clamp01(x);
  return { x: point, y: makeCurve(recipe.curves[channel])(point) };
}

/** Inserts a point keeping x ordered; returns the same array when it would sit on an existing point. */
export function insertCurvePoint(points: CurvePoint[], point: CurvePoint): CurvePoint[] {
  if (points.some((p) => Math.abs(p.x - point.x) < MIN_POINT_GAP)) return points;
  return [...points, point].sort((a, b) => a.x - b.x);
}

export function addPickedPoint(recipe: RetouchRecipe, channel: CurveChannel, pixel: Vec3): RetouchRecipe {
  const points = recipe.curves[channel];
  const next = insertCurvePoint(points, curvePointFromPick(recipe, channel, pixel));
  return next === points ? recipe : withCurve(recipe, channel, next);
}
