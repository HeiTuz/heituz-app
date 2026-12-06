export type Vec2 = { x: number; y: number };

export function enhanceCircleSample(
  point: Vec2,
  center: Vec2,
  radius: number,
  intensity: number,
  maskR: number,
  aspect: Vec2,
): Vec2 {
  if (aspect.x === 0 || aspect.y === 0) throw new Error("enhance circle aspect is zero");
  const current = { x: point.x / aspect.x, y: point.y / aspect.y };
  const dx = current.x - center.x;
  const dy = current.y - center.y;
  const dist = Math.hypot(dx, dy);
  if (!(dist < radius)) return { x: point.x, y: point.y };
  const unit = dist / radius;
  const weight = 1 - intensity * (1 - unit * unit) * (1 - maskR);
  return {
    x: (center.x + dx * weight) * aspect.x,
    y: (center.y + dy * weight) * aspect.y,
  };
}
