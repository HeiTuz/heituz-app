import type { FaceKey } from "../faceKeys";
import { together, type Builder } from "./builders";

/** Signs: + is bigger, shorter (tip up), to the photo's right, wider, and a larger tip. */
export const NOSE_BUILDERS: Partial<Record<FaceKey, Builder>> = {
  noseSize: (ctx, input) => [ctx.grow(ctx.mid(ctx.topo.noseTip, ctx.topo.noseBridge, ...ctx.topo.noseWing), 0.15 * input.left, 0.3)],
  noseLength: (ctx, input) => [
    ctx.move(ctx.topo.noseTip, 0, -0.05 * input.left, 0.16),
    ctx.move(ctx.mid(ctx.topo.noseBase, ctx.topo.noseUnder), 0, -0.02 * input.left, 0.14),
  ],
  noseShift: (ctx, input) => [ctx.topo.noseTip, ctx.topo.noseBridgeLow, ...ctx.topo.noseWing].map((index) => ctx.move(index, 0.045 * input.left, 0, 0.17)),
  noseBridge: (ctx, input) => [ctx.stretch(ctx.mid(ctx.topo.noseBridgeTop, ctx.topo.noseBridge, ctx.topo.noseBridgeLow), 0, 0.25 * input.left, 0, 0.1)],
  noseWidth: (ctx, input) => together(ctx, input, (s) => [ctx.move(s.i(...ctx.topo.noseWing), s.sx * 0.035 * s.v, 0, 0.2)]),
  noseTip: (ctx, input) => [ctx.grow(ctx.topo.noseTip, 0.25 * input.left, 0.1)],
};
