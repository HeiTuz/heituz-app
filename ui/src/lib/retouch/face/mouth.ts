import type { FaceKey } from "../faceKeys";
import { together, type Builder } from "./builders";
import type { FaceCtx } from "./context";

const lipsCentre = (ctx: FaceCtx) => ctx.mid(ctx.topo.upperLipInner, ctx.topo.lowerLipInner);

/** Signs: + is bigger, wider, higher on the face, to the photo's right; mouthTilt lowers the photo-right corner; smile lifts both corners. */
export const MOUTH_BUILDERS: Partial<Record<FaceKey, Builder>> = {
  mouthSize: (ctx, input) => [ctx.grow(lipsCentre(ctx), 0.15 * input.left, 0.3)],
  mouthWidth: (ctx, input) => together(ctx, input, (s) => [ctx.move(s.i(...ctx.topo.mouthCorner), s.sx * 0.04 * s.v, 0, 0.2)]),
  mouthVertical: (ctx, input) => [ctx.move(lipsCentre(ctx), 0, -0.06 * input.left, 0.27)],
  mouthShift: (ctx, input) => [ctx.move(lipsCentre(ctx), 0.05 * input.left, 0, 0.27)],
  lipMShape: (ctx, input) => [
    ctx.move(ctx.topo.upperLipPeaks[0], 0, -0.018 * input.left, 0.07), ctx.move(ctx.topo.upperLipPeaks[1], 0, -0.018 * input.left, 0.07),
    ctx.move(ctx.topo.upperLipTop, 0, 0.008 * input.left, 0.06),
  ],
  mouthTilt: (ctx, input) => [ctx.spin(lipsCentre(ctx), 0.2 * input.left, 0.3)],
  upperLip: (ctx, input) => [ctx.stretch(ctx.topo.upperLipInner, Math.PI / 2, 0.3 * input.left, 0, 0.1)],
  lowerLip: (ctx, input) => [ctx.stretch(ctx.topo.lowerLipInner, Math.PI / 2, 0.3 * input.left, 0, 0.1)],
  smile: (ctx, input) => together(ctx, input, (s) => [ctx.move(s.i(...ctx.topo.mouthCorner), 0, -0.035 * s.v, 0.12)]),
};
