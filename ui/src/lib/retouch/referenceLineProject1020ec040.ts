export type Vec2 = { x: number; y: number };

/** 0x1020ec040. Perpendicular projection of `point` onto the line through `a` and `b`. */
export function lineProject1020ec040(a: Vec2, b: Vec2, point: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const inv = 1 / Math.hypot(dx, dy);
  const ux = dx * inv;
  const uy = dy * inv;
  const t = ux * (point.x - a.x) + uy * (point.y - a.y);
  return { x: a.x + t * ux, y: a.y + t * uy };
}