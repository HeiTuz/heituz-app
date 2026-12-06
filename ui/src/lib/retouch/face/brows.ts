import type { FaceKey } from "../faceKeys";
import type { FaceCtx, Side } from "./context";
import type { Builder } from "./builders";

const browCentre = (ctx: FaceCtx, s: Side) => {
  const t = ctx.topo;
  return ctx.mid(s.i(...t.browOuter), s.i(...t.browPeak), s.i(...t.browInner), s.i(...t.browMid));
};

/** Signs: + is thicker, farther apart, outer end up, higher arch, higher on the face. */
export const BROW_BUILDERS: Partial<Record<FaceKey, Builder>> = {
  browThickness: (ctx, input) => ctx.sides(input, (s) => [ctx.stretch(browCentre(ctx, s), Math.PI / 2, 0.25 * s.v, 0, 0.14)]),
  browDistance: (ctx, input) => ctx.sides(input, (s) => [ctx.move(browCentre(ctx, s), s.sx * 0.05 * s.v, 0, 0.18)]),
  browTilt: (ctx, input) => ctx.sides(input, (s) => [ctx.spin(browCentre(ctx, s), -s.sx * 0.3 * s.v, 0.22)]),
  browArch: (ctx, input) => ctx.sides(input, (s) => [ctx.move(s.i(...ctx.topo.browPeak), 0, -0.035 * s.v, 0.12)]),
  browPosition: (ctx, input) => ctx.sides(input, (s) => [ctx.move(browCentre(ctx, s), 0, -0.06 * s.v, 0.2)]),
};
