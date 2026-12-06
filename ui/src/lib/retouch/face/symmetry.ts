import type { FaceKey } from "../faceKeys";
import { together, type Builder } from "./builders";
import type { FaceCtx, Side } from "./context";

const MAX_PULL = 0.08;
const TURNED_RATIO = 0.55;
const FRONTAL_RATIO = 0.85;

/** Mirroring a turned face pulls the near side onto the far side's foreshortened shape, so it fades out as the head turns. */
function frontalness(ctx: FaceCtx): number {
  const [right, left] = ctx.topo.widthEnds.map((index) => ctx.delta(ctx.topo.noseTip, index));
  const near = Math.hypot(right.u, right.v), far = Math.hypot(left.u, left.v);
  const ratio = Math.min(near, far) / (Math.max(near, far) || 1);
  return Math.max(0, Math.min(1, (ratio - TURNED_RATIO) / (FRONTAL_RATIO - TURNED_RATIO)));
}

function mirrorOf(ctx: FaceCtx, index: number): { u: number; v: number } {
  const top = ctx.at(ctx.topo.foreheadTop);
  const chin = ctx.at(ctx.topo.chin);
  const origin = ctx.mid(ctx.topo.foreheadTop, ctx.topo.noseTip, ctx.topo.chin);
  const ax = (chin.x - top.x) * ctx.W;
  const ay = (chin.y - top.y) * ctx.H;
  const length = Math.hypot(ax, ay) || 1;
  const p = ctx.at(index);
  const qx = (p.x - origin.x) * ctx.W;
  const qy = (p.y - origin.y) * ctx.H;
  const along = (qx * ax + qy * ay) / length;
  const foot = { x: ax / length * along, y: ay / length * along };
  return { u: (2 * foot.x - qx) / ctx.fw, v: (2 * foot.y - qy) / ctx.fw };
}

/** Where a landmark sits relative to the face centre, in face widths. */
function offsetOf(ctx: FaceCtx, index: number): { u: number; v: number } {
  const origin = ctx.mid(ctx.topo.foreheadTop, ctx.topo.noseTip, ctx.topo.chin);
  const p = ctx.at(index);
  return { u: (p.x - origin.x) * ctx.W / ctx.fw, v: (p.y - origin.y) * ctx.H / ctx.fw };
}

/** The right point moves to where the mirrored left point lies: zero for a symmetric face, so low values stay gentle. */
function pullToMirror(ctx: FaceCtx, amount: number) {
  return ctx.topo.mirrorPairs.map(([right, left]) => {
    const target = mirrorOf(ctx, left);
    const own = offsetOf(ctx, right);
    const u = (target.u - own.u) * amount;
    const v = (target.v - own.v) * amount;
    const size = Math.min(MAX_PULL, Math.hypot(u, v)) || 1e-6;
    const scale = Math.min(1, MAX_PULL / (Math.hypot(u, v) || 1));
    return ctx.move(right, u * scale, v * scale, Math.max(0.16, size * 2.3));
  });
}

const eyeCentre = (ctx: FaceCtx, s: Side) => {
  const t = ctx.topo;
  return ctx.mid(s.i(...t.eyeOuter), s.i(...t.eyeInner), s.i(...t.eyeLidUpper), s.i(...t.eyeLidLower));
};
const eyeSpan = (ctx: FaceCtx, s: Side) => {
  const span = ctx.delta(s.i(...ctx.topo.eyeOuter), s.i(...ctx.topo.eyeInner));
  return Math.hypot(span.u, span.v);
};

/** 0 leaves the face as it is; 100 pulls the person's right side onto the mirror of the left, levels the eyes, or evens their size. */
export const SYMMETRY_BUILDERS: Partial<Record<FaceKey, Builder>> = {
  faceSymmetry: (ctx, input) => pullToMirror(ctx, input.left * frontalness(ctx)),
  eyeLevel: (ctx, input) => {
    const [right, left] = [ctx.at(eyeCentre(ctx, { sx: -1, v: 1, i: (r) => r })), ctx.at(eyeCentre(ctx, { sx: 1, v: 1, i: (_r, l) => l }))];
    const level = (right.y + left.y) / 2;
    return together(ctx, input, (s) => {
      const own = s.sx < 0 ? right : left;
      return [ctx.move(eyeCentre(ctx, s), 0, (level - own.y) * ctx.H / ctx.fw * s.v, 0.19)];
    });
  },
  eyeBalance: (ctx, input) => {
    const sides: Side[] = [{ sx: -1, v: 1, i: (r) => r }, { sx: 1, v: 1, i: (_r, l) => l }];
    const spans = sides.map((s) => eyeSpan(ctx, s));
    const big = Math.max(...spans);
    return together(ctx, input, (s) => {
      const span = spans[s.sx < 0 ? 0 : 1];
      // A handle's scale s enlarges the content by 1 / (1 - s), and the flat core keeps the corners at that full scale, as in fullEyeSize.
      return [{ ...ctx.grow(eyeCentre(ctx, s), (1 - span / big) * s.v, 0.19), flatRadius: 0.85 }];
    });
  },
};
