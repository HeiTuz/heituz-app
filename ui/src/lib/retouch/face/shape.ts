import type { FaceKey } from "../faceKeys";
import { down, outward, toCentre, together, type Builder } from "./builders";
import type { FaceCtx, KeyInput, Side } from "./context";

/** A linked pair splits into the shared part (the original single midline stretch) and the antisymmetric part. */
const halves = (input: KeyInput) => ({ shared: (input.left + input.right) / 2, delta: (input.left - input.right) / 2 });

/** One side of the forehead: the midline top and glabella stay, that side's upper corner picks the side (54 the person's right). */
const sideCentre = (ctx: FaceCtx, s: Side) => ctx.mid(ctx.topo.foreheadTop, ctx.topo.noseBridgeTop, s.i(...ctx.topo.foreheadSide));
const lipsCentre = (ctx: FaceCtx) => ctx.mid(ctx.topo.upperLipTop, ctx.topo.upperLipInner, ctx.topo.lowerLipInner, ctx.topo.lowerLipBottom);

/**
 * Signs: + is bigger, wider, longer, higher; jaw, vShape and chinTaper are slimmer/pointier on +.
 * Distances are face widths (landmark 234 to 454) and stay below 0.45 of the handle radius.
 */
export const SHAPE_BUILDERS: Partial<Record<FaceKey, Builder>> = {
  faceSize: (ctx, input) => {
    const centre = ctx.mid(ctx.topo.foreheadTop, ctx.topo.chin, ...ctx.topo.widthEnds);
    return ctx.topo.faceSizeRing.map((index) => {
      const p = ctx.delta(centre, index);
      const length = Math.hypot(p.u, p.v) || 1;
      return ctx.move(index, p.u / length * 0.06 * input.left, p.v / length * 0.06 * input.left, 0.24);
    });
  },
  faceWidth: (ctx, input) => ctx.sides(input, (s) => outward(ctx, s, [ctx.topo.widthEnds], 0.0926, 0.22)),
  temple: (ctx, input) => ctx.sides(input, (s) => outward(ctx, s, [ctx.topo.temple, ctx.topo.templeUpper], 0.07, 0.2)),
  cheekbone: (ctx, input) => ctx.sides(input, (s) => outward(ctx, s, ctx.topo.cheekbone, 0.05, 0.2)),
  jaw: (ctx, input) => ctx.sides(input, (s) => toCentre(ctx, s, ctx.topo.jaw, 0.1, 0.198)),
  vShape: (ctx, input) => ctx.sides(input, (s) => outward(ctx, s, ctx.topo.vLine, -0.05, 0.2)),
  jawlineLength: (ctx, input) => together(ctx, input, (s) => down(ctx, s, ctx.topo.jawAngle, 0.06, 0.2)),
  hairline: (ctx, input) => [ctx.move(ctx.topo.foreheadTop, 0, -0.09 * input.left, 0.42)],
  foreheadHeight: (ctx, input) => [ctx.stretch(ctx.mid(ctx.topo.foreheadTop, ctx.topo.noseBridgeTop), Math.PI / 2, 0.22 * input.left, 0, 0.36)],
  foreheadWidth: (ctx, input) => {
    const { shared, delta } = halves(input);
    return [
      ctx.stretch(ctx.mid(ctx.topo.foreheadTop, ctx.topo.noseBridgeTop), 0, 0.18 * shared, 0, 0.4),
      ...ctx.sides({ left: delta, right: -delta }, (s) => [ctx.stretch(sideCentre(ctx, s), 0, 0.18 * s.v, 0, 0.4)]),
      ...ctx.sides(input, (s) => outward(ctx, s, [ctx.topo.foreheadSide, ctx.topo.foreheadSideUpper], 0.05, 0.2)),
    ];
  },
  philtrum: (ctx, input) => [ctx.move(lipsCentre(ctx), 0, 0.05 * input.left, 0.26)],
  middleSection: (ctx, input) => [
    ctx.move(ctx.mid(ctx.topo.noseBase, ...ctx.topo.noseWing), 0, 0.05 * input.left, 0.2),
    ctx.move(ctx.topo.noseBridgeTop, 0, -0.025 * input.left, 0.18),
  ],
  lowerSection: (ctx, input) => [
    ctx.move(ctx.topo.chin, 0, 0.07 * input.left, 0.22),
    ctx.move(lipsCentre(ctx), 0, 0.035 * input.left, 0.26),
  ],
  chinTaper: (ctx, input) => together(ctx, input, (s) => outward(ctx, s, ctx.topo.chinSides, -0.045, 0.16)),
  chinLength: (ctx, input) => [ctx.move(ctx.topo.chin, 0, 0.065 * input.left, 0.22)],
  chinShape: (ctx, input) => [ctx.stretch(ctx.topo.chin, 0, 0.25 * input.left, 0, 0.2)],
  faceLift: (ctx, input) => {
    // Pushed along the eye line, not the photo's x axis, so a tilted head lifts along its own face.
    const e = ctx.delta(ctx.mid(ctx.topo.eyeOuter[0], ctx.topo.eyeInner[0]), ctx.mid(ctx.topo.eyeOuter[1], ctx.topo.eyeInner[1]));
    const length = Math.hypot(e.u, e.v) || 1;
    return ctx.sides(input, (s) => {
      const gain = s.v > 0 ? 1.5 : 1;
      return ctx.topo.faceLiftRows.flatMap((row) => row.pairs.map(([r, l]) => {
        const a = s.sx * row.strength * gain * s.v;
        return ctx.move(s.i(r, l), a * e.u / length, a * e.v / length, 0.22);
      }));
    });
  },
  facePitch: (ctx, input) => [
    ctx.move(ctx.topo.noseTip, 0, 0.036 * input.left, 0.26),
    ctx.move(ctx.topo.noseBridgeTop, 0, 0.041 * input.left, 0.26),
    ctx.move(ctx.mid(ctx.topo.upperLipInner, ctx.topo.lowerLipInner), 0, 0.034 * input.left, 0.26),
    ctx.move(ctx.mid(ctx.topo.noseBase), 0, 0.028 * input.left, 0.22),
  ],
};
