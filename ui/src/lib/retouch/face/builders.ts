import type { FaceCtx, KeyInput, Side } from "./context";
import type { Handle } from "./handle";

export type Builder = (ctx: FaceCtx, input: KeyInput) => Handle[];

/** Landmark pairs, person's right (photo left) first. */
export type Pair = readonly [number, number];

/** The same value on both sides, for keys that are not split into left and right. */
export const together = (ctx: FaceCtx, input: KeyInput, make: (side: Side) => Handle[]): Handle[] =>
  ctx.sides({ left: input.left, right: input.left }, make);

/** Every pair moves away from the face centre by `amount` face widths (negative: toward it). */
export function outward(ctx: FaceCtx, s: Side, pairs: readonly Pair[], amount: number, R: number): Handle[] {
  return pairs.map(([r, l]) => ctx.move(s.i(r, l), s.sx * amount * s.v, 0, R));
}

/** Every pair moves toward the centre line by `factor` of its distance to it (negative: away). */
export function toCentre(ctx: FaceCtx, s: Side, pairs: readonly Pair[], factor: number, R: number): Handle[] {
  return pairs.map(([r, l]) => {
    const index = s.i(r, l);
    const gap = ctx.delta(index, { x: ctx.cx, y: ctx.at(index).y }).u;
    return ctx.move(index, gap * factor * s.v, 0, R);
  });
}

/** Every pair moves down by `amount` face widths (negative: up). */
export function down(ctx: FaceCtx, s: Side, pairs: readonly Pair[], amount: number, R: number): Handle[] {
  return pairs.map(([r, l]) => ctx.move(s.i(r, l), 0, amount * s.v, R));
}
