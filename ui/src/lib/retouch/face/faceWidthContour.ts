import type { FaceCtx, KeyInput } from "./context";
import type { Handle } from "./handle";

const CONTOUR_WEIGHTS: readonly number[] = [0.7, 1, 1, 0.85, 0.45];
const RADIUS = 0.19;
const POSITIVE_GAIN = 0.006;
const NEGATIVE_GAIN = 0.012;

export function faceWidthContour(ctx: FaceCtx, input: KeyInput): Handle[] {
  return ctx.sides(input, (s) => {
    const gain = s.v > 0 ? POSITIVE_GAIN : NEGATIVE_GAIN;
    const feather = 0.025 * ctx.fw / ctx.W;
    const left = s.sx > 0 ? ctx.cx + feather : 0;
    const right = s.sx > 0 ? 1 : ctx.cx - feather;
    const region = { x: (left + right) / 2, y: 0.5, xx: 1, xy: 0, yx: 0, yy: 1,
      halfWidth: (right - left) / 2, halfHeight: 0.5, feather };
    const t = ctx.topo;
    const contourPairs = [t.temple, t.widthEnds, t.jawAngle[1], t.jaw[0], t.jaw[2]];
    return contourPairs.map(([right, left], index) => {
      const handle = ctx.move(s.i(right, left), s.sx * s.v * gain * CONTOUR_WEIGHTS[index], 0, RADIUS);
      return { ...handle, region, group: `faceWidth-contour-${s.sx > 0 ? "left" : "right"}`, maskKind: "head" as const };
    });
  });
}
