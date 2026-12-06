import { eyeResample1020ea2d8, type Vec2 } from "./referenceEyeSpline.ts";

const f32 = (hex: number): number => {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, hex, false);
  return view.getFloat32(0, false);
};

export const EYE_OBJECT_DEFAULTS = {
  0x88: 0.25,
  0x8c: 0.25,
  0x90: f32(0x3ee66666),
  0x94: f32(0x3e99999a),
  0x98: 0.5,
  0x9c: 1,
  0xa0: 1,
} as const;

export const EYE_MESH_CORNER_SCALE = f32(0x3fc00008);
export const EYE_MESH_MIDDLE_PUSH = f32(0x40200004);
export const EYE_MESH_OUTER_PUSH = f32(0x40400004);
export const EYE_MESH_STEPS = 6;
export const EYE_INNER_RING_SCALE = f32(0x3f8ae15b);
const EYE_INNER_RING_EPS = 1e-8;
const EYE_INNER_RING_START = { 1: 0xa0, 0: 0x128 } as const;
const EYE_INNER_RING_COUNT = 15;

export type EyeMeshFlag = 0 | 1;
export type EyePointAt = (byteOffset: number) => Vec2;

const CENTER_RADIUS_OFFSETS = {
  1: { center: 0x120, a: 0xe0, b: 0x100 },
  0: { center: 0x1b0, a: 0x170, b: 0x190 },
} as const;

const MESH_OFFSETS = {
  1: { center: 0x120, mid1: 0xc0, mid2: 0x100, corner1: 0xa0, corner2: 0xe0 },
  0: { center: 0x1a8, mid1: 0x148, mid2: 0x188, corner1: 0x168, corner2: 0x128 },
} as const;

export function eyeCenterRadius1022630c0(record: EyePointAt, flag: EyeMeshFlag): { center: Vec2; radius: number } {
  const o = CENTER_RADIUS_OFFSETS[flag];
  const c = record(o.center);
  const a = record(o.a);
  const b = record(o.b);
  const third = f32(0x3eaaaaab);
  const g = { x: (a.x + c.x + b.x) * third, y: (a.y + c.y + b.y) * third };
  const radius = (Math.hypot(a.x - g.x, a.y - g.y) + Math.hypot(b.x - g.x, b.y - g.y)) * 0.5;
  return { center: { x: c.x, y: c.y }, radius };
}

const push = (p: Vec2, c: Vec2, k: number): Vec2 => ({ x: p.x + (p.x - c.x) * k, y: p.y + (p.y - c.y) * k });

export function eyeInnerRing102265238(meshRecord: EyePointAt, flag: EyeMeshFlag, center: Vec2, radius: number): Vec2[] {
  const start = EYE_INNER_RING_START[flag];
  const out: Vec2[] = [];
  for (let i = 0; i < EYE_INNER_RING_COUNT; i += 1) {
    const p = meshRecord(start + i * 8);
    const q = radius / Math.hypot(center.x - p.x, center.y - p.y);
    const s = q - 1 < EYE_INNER_RING_EPS ? q * EYE_INNER_RING_SCALE : EYE_INNER_RING_SCALE;
    out.push({ x: center.x + (p.x - center.x) * s, y: center.y + (p.y - center.y) * s });
  }
  return out;
}

export function eyeMesh72(
  baseRecord: EyePointAt,
  meshRecord: EyePointAt,
  flag: EyeMeshFlag,
  fields: { 0x90: number; 0x94: number; 0x98: number } = EYE_OBJECT_DEFAULTS,
): Vec2[] {
  const { center, radius } = eyeCenterRadius1022630c0(baseRecord, flag);
  const inner = eyeInnerRing102265238(meshRecord, flag, center, radius);
  const { middle, outer } = eyeRings102265238(meshRecord, flag, fields);
  return [center, ...inner, ...middle, ...outer];
}

export function eyeRings102265238(
  meshRecord: EyePointAt,
  flag: EyeMeshFlag,
  fields: { 0x90: number; 0x94: number; 0x98: number } = EYE_OBJECT_DEFAULTS,
): { middle: Vec2[]; outer: Vec2[] } {
  const o = MESH_OFFSETS[flag];
  const c = meshRecord(o.center);
  const near = fields[0x94];
  const mid = fields[0x98] + near;
  const far = fields[0x90] * EYE_MESH_CORNER_SCALE;
  const corner1Near = push(meshRecord(o.corner1), c, near);
  const corner1Far = push(meshRecord(o.corner1), c, far);
  const corner2Near = push(meshRecord(o.corner2), c, near);
  const corner2Far = push(meshRecord(o.corner2), c, far);
  const mid1 = push(meshRecord(o.mid1), c, mid);
  const mid2 = push(meshRecord(o.mid2), c, mid);

  const s1 = eyeResample1020ea2d8([corner1Near, mid1, corner2Near], EYE_MESH_STEPS);
  const s2 = eyeResample1020ea2d8([corner1Far, push(s1[7], c, fields[0x90] * EYE_MESH_MIDDLE_PUSH), corner2Far], EYE_MESH_STEPS);
  const s3 = eyeResample1020ea2d8([corner2Near, mid2, corner1Near], EYE_MESH_STEPS);
  const s4 = eyeResample1020ea2d8([corner2Far, push(s3[7], c, fields[0x90] * EYE_MESH_OUTER_PUSH), corner1Far], EYE_MESH_STEPS);

  return {
    middle: [...s1, ...s3.slice(1, 14)],
    outer: [...s2, ...s4.slice(1, 14)],
  };
}
