import assert from "node:assert/strict";
import { it } from "node:test";
import {
  EYE_MESH_CORNER_SCALE,
  EYE_MESH_MIDDLE_PUSH,
  EYE_MESH_OUTER_PUSH,
  EYE_INNER_RING_SCALE,
  EYE_OBJECT_DEFAULTS,
  eyeCenterRadius1022630c0,
  eyeInnerRing102265238,
  eyeMesh72,
  eyeRings102265238,
} from "../ui/src/lib/retouch/referenceEyeMesh.ts";

const f32bits = (v: number) => {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, v, false);
  return view.getUint32(0, false);
};

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

function record(points: Record<number, { x: number; y: number }>) {
  return (offset: number) => {
    const p = points[offset];
    if (!p) throw new Error(`no point at ${offset.toString(16)}`);
    return p;
  };
}

const EYE_A = record({
  0x120: { x: 10, y: 10 },
  0xa0: { x: 4, y: 10 },
  0xc0: { x: 10, y: 7 },
  0xe0: { x: 16, y: 10 },
  0x100: { x: 10, y: 12 },
});

it("keeps the constructor defaults and mesh constants bit-exact", () => {
  assert.equal(f32bits(EYE_OBJECT_DEFAULTS[0x90]), 0x3ee66666);
  assert.equal(f32bits(EYE_OBJECT_DEFAULTS[0x94]), 0x3e99999a);
  assert.equal(EYE_OBJECT_DEFAULTS[0x98], 0.5);
  assert.equal(f32bits(EYE_MESH_CORNER_SCALE), 0x3fc00008);
  assert.equal(f32bits(EYE_MESH_MIDDLE_PUSH), 0x40200004);
  assert.equal(f32bits(EYE_MESH_OUTER_PUSH), 0x40400004);
});

it("takes the eye radius as the mean distance of two points to the three-point centroid", () => {
  const { center, radius } = eyeCenterRadius1022630c0(EYE_A, 1);
  assert.deepEqual(center, { x: 10, y: 10 });
  const g = { x: 12, y: 32 / 3 };
  close(radius, (Math.hypot(16 - g.x, 10 - g.y) + Math.hypot(10 - g.x, 12 - g.y)) / 2);
});

it("builds 28 middle and 28 outer points", () => {
  const { middle, outer } = eyeRings102265238(EYE_A, 1);
  assert.equal(middle.length, 28);
  assert.equal(outer.length, 28);
});

it("starts the middle ring at corner1 pushed by +0x94 and passes corner2 at index 14", () => {
  const { middle } = eyeRings102265238(EYE_A, 1);
  const k = EYE_OBJECT_DEFAULTS[0x94];
  close(middle[0].x, 4 + (4 - 10) * k);
  close(middle[0].y, 10);
  close(middle[14].x, 16 + (16 - 10) * k);
  close(middle[7].y, 7 + (7 - 10) * (EYE_OBJECT_DEFAULTS[0x98] + k));
});

it("pushes the outer corners by +0x90 times 1.500001", () => {
  const { outer } = eyeRings102265238(EYE_A, 1);
  const k = EYE_OBJECT_DEFAULTS[0x90] * EYE_MESH_CORNER_SCALE;
  close(outer[0].x, 4 + (4 - 10) * k);
  close(outer[14].x, 16 + (16 - 10) * k);
});

it("pulls outside points onto the 1.0850023 circle and pushes inside points out by 1.0850023", () => {
  const points: Record<number, { x: number; y: number }> = {};
  for (let i = 0; i < 15; i += 1) points[0xa0 + i * 8] = i % 2 === 0 ? { x: 10 + 8, y: 10 } : { x: 10, y: 10 + 2 };
  const ring = eyeInnerRing102265238(record(points), 1, { x: 10, y: 10 }, 4);
  assert.equal(ring.length, 15);
  close(ring[0].x, 10 + 4 * EYE_INNER_RING_SCALE);
  close(ring[0].y, 10);
  close(ring[1].y, 10 + 2 * EYE_INNER_RING_SCALE);
  assert.equal(f32bits(EYE_INNER_RING_SCALE), 0x3f8ae15b);
});

it("assembles center, 15 inner, 28 middle and 28 outer points", () => {
  const base = record({ 0x120: { x: 10, y: 10 }, 0xe0: { x: 16, y: 10 }, 0x100: { x: 10, y: 12 } });
  const pts: Record<number, { x: number; y: number }> = {};
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    pts[0xa0 + i * 8] = { x: 10 - 6 * Math.cos(a), y: 10 - 3 * Math.sin(a) };
  }
  pts[0x120] = { x: 10, y: 10 };
  const mesh = eyeMesh72(base, record(pts), 1);
  assert.equal(mesh.length, 72);
  assert.deepEqual(mesh[0], { x: 10, y: 10 });
});

it("reads the second eye from its own offsets", () => {
  const eyeB = record({
    0x1a8: { x: 50, y: 10 },
    0x168: { x: 44, y: 10 },
    0x148: { x: 50, y: 7 },
    0x128: { x: 56, y: 10 },
    0x188: { x: 50, y: 12 },
  });
  const { middle } = eyeRings102265238(eyeB, 0);
  close(middle[0].x, 44 + (44 - 50) * EYE_OBJECT_DEFAULTS[0x94]);
});
