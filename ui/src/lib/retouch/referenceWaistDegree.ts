export type Vec2 = { x: number; y: number };

export type WaistDegreeResult = {
  ok: boolean;
  base: Vec2[];
  other: Vec2[];
  slots: number[];
};

const SCALE_NUMERATOR = 0.08;
const SPAN_GAIN = 3;
const MIDDLE_SLOT_GAIN = 1.8;

function hypot(point: Vec2, other: Vec2): number {
  return Math.hypot(point.x - other.x, point.y - other.y);
}

function scalePoint(point: Vec2, divisorX: number, divisorY: number): Vec2 {
  return { x: point.x / divisorX, y: point.y / divisorY };
}

export function waistDegreeApply(args: {
  degree: number;
  gate: number;
  mix: number;
  base: readonly Vec2[];
  other: readonly Vec2[];
  scale: number;
  divisorX: number;
  divisorY: number;
  reference?: Vec2;
}): WaistDegreeResult {
  const { degree, gate, mix, base, other, scale, divisorX, divisorY, reference } = args;
  if (base.length !== 3 || other.length !== 3) throw new Error("waist degree apply expects 3 points");
  if (scale === 0) throw new Error("waist degree scale is zero");
  if (divisorX === 0 || divisorY === 0) throw new Error("waist degree divisor is zero");
  const distances = [hypot(base[1], base[0]), hypot(base[2], base[1])];
  const spans = [distances[0], (distances[0] + distances[1]) * 0.5, distances[1]];
  const nextBase = base.map((point) => ({ ...point }));
  const nextOther = other.map((point) => ({ ...point }));
  const slots: number[] = [];
  const slotValue = (degree * SCALE_NUMERATOR * mix) / scale;
  for (let i = 0; i < 3; i += 1) {
    const weight = spans[i] * SPAN_GAIN * scale;
    if (gate > 0) {
      if (!reference) throw new Error("waist degree reference missing");
      if (hypot(reference, nextBase[i]) < weight + gate) {
        return { ok: false, base: nextBase, other: nextOther, slots };
      }
    }
    const origin = nextBase[i];
    const toward = nextOther[i];
    const dx = toward.x - origin.x;
    const dy = toward.y - origin.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) throw new Error("waist degree direction is zero");
    const moved = {
      x: origin.x + (dx / length) * weight,
      y: origin.y + (dy / length) * weight,
    };
    slots.push(slotValue);
    nextBase[i] = scalePoint(origin, divisorX, divisorY);
    nextOther[i] = scalePoint(moved, divisorX, divisorY);
  }
  slots[0] = 0;
  slots[1] *= MIDDLE_SLOT_GAIN;
  slots[2] = 0;
  return { ok: true, base: nextBase, other: nextOther, slots };
}
