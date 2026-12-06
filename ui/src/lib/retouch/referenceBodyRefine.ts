export type Vec2 = { x: number; y: number };

export function bodyRefineSample(original: Vec2, deformed: Vec2, maskR: number): Vec2 {
  const degree = 1 - maskR;
  if (!(degree > 0.01)) return { x: original.x, y: original.y };
  return {
    x: original.x + (deformed.x - original.x) * degree,
    y: original.y + (deformed.y - original.y) * degree,
  };
}
