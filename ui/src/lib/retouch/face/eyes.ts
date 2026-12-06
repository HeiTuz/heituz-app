import type { FaceKey } from "../faceKeys";
import type { FaceCtx, Side } from "./context";
import type { Builder } from "./builders";
import { eyeWholeDegree, eyeWholeScale } from "../referenceRanges";

/** Corners, lids and iris of the person's right eye (first) and left eye (second). */
const eyeCentre = (ctx: FaceCtx, s: Side) => {
  const t = ctx.topo;
  return ctx.mid(s.i(...t.eyeOuter), s.i(...t.eyeInner), s.i(...t.eyeLidUpper), s.i(...t.eyeLidLower));
};

function irisRadius(ctx: FaceCtx, s: Side): number {
  const first = s.i(...ctx.topo.irisEdge);
  const iris = s.i(...ctx.topo.iris);
  const radii = [0, 1, 2, 3].map((k) => Math.hypot(ctx.delta(iris, first + k).u, ctx.delta(iris, first + k).v));
  return radii.reduce((a, b) => a + b, 0) / 4;
}

export const fullEyeSize: Builder = (ctx, input) => ctx.sides(input, (side) => {
  const degree = eyeWholeDegree(side.v);
  const inverseScale = 1 - 1 / eyeWholeScale(degree);
  return [{ ...ctx.grow(eyeCentre(ctx, side), inverseScale, 0.19), flatRadius: 0.85 }];
});

/** Signs: + is bigger, wider apart, higher, outer corner up on tilt; inner and outer corners extend outward on +. */
export const EYE_BUILDERS: Partial<Record<FaceKey, Builder>> = {
  eyeSize: (ctx, input) => ctx.sides(input, (s) => [ctx.grow(eyeCentre(ctx, s), 0.2 * s.v, 0.19)]),
  eyeballSize: (ctx, input) => ctx.sides(input, (s) => {
    const radius = Math.max(0.02, irisRadius(ctx, s));
    return [ctx.grow(s.i(...ctx.topo.iris), 0.3 * s.v, radius * 2.4)];
  }),
  eyeHeight: (ctx, input) => ctx.sides(input, (s) => [ctx.stretch(eyeCentre(ctx, s), Math.PI / 2, 0.3 * s.v, 0, 0.17)]),
  eyeWidth: (ctx, input) => ctx.sides(input, (s) => [ctx.stretch(eyeCentre(ctx, s), 0, 0.2 * s.v, 0, 0.19)]),
  eyeDistance: (ctx, input) => ctx.sides(input, (s) => [ctx.move(eyeCentre(ctx, s), s.sx * 0.05 * s.v, 0, 0.19)]),
  eyeInner: (ctx, input) => ctx.sides(input, (s) => [ctx.move(s.i(...ctx.topo.eyeInner), -s.sx * 0.04 * s.v, 0, 0.09)]),
  eyeOuter: (ctx, input) => ctx.sides(input, (s) => [ctx.move(s.i(...ctx.topo.eyeOuter), s.sx * 0.04 * s.v, 0, 0.09)]),
  eyeTilt: (ctx, input) => ctx.sides(input, (s) => [ctx.spin(eyeCentre(ctx, s), -s.sx * 0.25 * s.v, 0.19)]),
  eyePosition: (ctx, input) => ctx.sides(input, (s) => [ctx.move(eyeCentre(ctx, s), 0, -0.04 * s.v, 0.19)]),
};
