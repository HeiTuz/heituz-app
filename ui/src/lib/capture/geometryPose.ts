import type { StickerVec3 } from "../retouch/skinStickerGeometry";

// Rodrigues 행렬에서 Rz(roll) Ry(yaw) Rx(pitch) 순서의 Euler 각을 읽는다.
export function angles(rotation: StickerVec3) {
  const theta = Math.hypot(...rotation);
  if (!theta) return { roll: 0, pitch: 0 };
  const [x, y, z] = rotation.map(v => v / theta);
  const s = Math.sin(theta), c = Math.cos(theta), t = 1 - c;
  return {
    roll: Math.atan2(t*x*y + s*z, c + t*x*x) * 180 / Math.PI,
    pitch: Math.atan2(t*y*z + s*x, c + t*z*z) * 180 / Math.PI,
  };
}
