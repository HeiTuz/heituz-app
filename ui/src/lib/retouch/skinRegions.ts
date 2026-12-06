import type { Landmark } from "./detectTypes";
import {
  blurPlane, faceWidth, fillDisc, fillPolygon, grow, newPlane, ring, ringsOf, type Pt, type Plane,
} from "./skinGeometry";
import { topologyForPoints, type FaceTopology } from "./face/topology";

export interface RegionPlanes {
  forehead: Plane;
  glabella: Plane;
  crow: Plane;
  smile: Plane;
  marionette: Plane;
  lips: Plane;
  iris: Plane;
  whites: Plane;
}

interface Frame {
  topo: FaceTopology;
  u: Pt;
  v: Pt;
  fw: number;
  pt: (index: number) => Pt;
}

function frameOf(face: readonly Landmark[], width: number, height: number): Frame {
  const pt = (index: number) => ({ x: face[index].x * width, y: face[index].y * height });
  const topo = topologyForPoints(face);
  const a = pt(topo.widthEnds[0]);
  const b = pt(topo.widthEnds[1]);
  const fw = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const u = { x: (b.x - a.x) / fw, y: (b.y - a.y) / fw };
  return { topo, u, v: { x: -u.y, y: u.x }, fw, pt };
}

/** Moves a point by a along the face's horizontal and b along its vertical, both in face widths. */
function shift(f: Frame, p: Pt, a: number, b: number): Pt {
  return { x: p.x + (f.u.x * a + f.v.x * b) * f.fw, y: p.y + (f.u.y * a + f.v.y * b) * f.fw };
}

function strip(f: Frame, from: Pt, to: Pt, half: number): Pt[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * half * f.fw;
  const ny = (dx / len) * half * f.fw;
  return [{ x: from.x + nx, y: from.y + ny }, { x: to.x + nx, y: to.y + ny }, { x: to.x - nx, y: to.y - ny }, { x: from.x - nx, y: from.y - ny }];
}

function foreheadPolygon(f: Frame): Pt[] {
  const lower = f.topo.browUpperRow.map((i) => shift(f, f.pt(i), 0, -0.03));
  return [...lower, ...f.topo.foreheadTopEdge.map((i) => shift(f, f.pt(i), 0, 0.005))];
}

function glabellaPolygon(f: Frame): Pt[] {
  const a = f.pt(f.topo.browInnerUpper[0]);
  const b = f.pt(f.topo.browInnerUpper[1]);
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const half = Math.max(0.045, (Math.hypot(a.x - b.x, a.y - b.y) / f.fw / 2) * 1.15);
  return [shift(f, mid, -half, -0.09), shift(f, mid, half, -0.09), shift(f, mid, half, 0.05), shift(f, mid, -half, 0.05)];
}

function crowPolygon(f: Frame, outer: number, inner: number): Pt[] {
  const o = f.pt(outer);
  const i = f.pt(inner);
  const len = Math.hypot(o.x - i.x, o.y - i.y) || 1;
  const dir = { x: (o.x - i.x) / len, y: (o.y - i.y) / len };
  const at = (along: number, across: number): Pt => ({
    x: o.x + (dir.x * along + f.v.x * across) * f.fw, y: o.y + (dir.y * along + f.v.y * across) * f.fw,
  });
  return [at(0.005, -0.035), at(0.11, -0.075), at(0.16, 0), at(0.12, 0.1), at(0.005, 0.045)];
}

/** Which side of the face a point is on: +1 toward the face's right edge, -1 toward its left. */
function sideOf(f: Frame, p: Pt): number {
  const nose = f.pt(f.topo.noseBase);
  return (p.x - nose.x) * f.u.x + (p.y - nose.y) * f.u.y >= 0 ? 1 : -1;
}

function nearestCorner(f: Frame, p: Pt): Pt {
  const corners = f.topo.mouthCorner.map((i) => f.pt(i));
  return corners.sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0];
}

function foldPolygons(f: Frame): { smile: Pt[][]; marionette: Pt[][] } {
  const smile: Pt[][] = [];
  const marionette: Pt[][] = [];
  for (const index of [f.topo.nostrils[0], f.topo.nostrils[1]]) {
    const base = f.pt(index);
    const corner = nearestCorner(f, base);
    const side = sideOf(f, base);
    smile.push(strip(f, shift(f, base, side * 0.035, 0.0), shift(f, corner, side * 0.035, 0.015), 0.04));
    marionette.push(strip(f, shift(f, corner, side * 0.01, 0.035), shift(f, corner, side * 0.02, 0.2), 0.035));
  }
  return { smile, marionette };
}

function subtract(plane: Plane, hole: Plane): void {
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] *= 1 - hole.data[i];
}

function eyePlane(face: readonly Landmark[], width: number, height: number): Plane {
  const eye = newPlane(width, height);
  for (const points of ringsOf(face).eyes) fillPolygon(eye, grow(ring(face, points, width, height), 0.96, 0.86));
  return eye;
}

function irisDiscs(f: Frame, scale: number, width: number, height: number): Plane {
  const discs = newPlane(width, height);
  for (const iris of [{ ring: f.topo.irisRing[0], center: f.topo.iris[0] }, { ring: f.topo.irisRing[1], center: f.topo.iris[1] }]) {
    const c = f.pt(iris.center);
    const r = iris.ring.reduce((s, i) => s + Math.hypot(f.pt(i).x - c.x, f.pt(i).y - c.y), 0) / iris.ring.length;
    fillDisc(discs, c, r * scale);
  }
  return discs;
}

function eyeParts(face: readonly Landmark[], f: Frame, width: number, height: number): { iris: Plane; whites: Plane } {
  const eye = eyePlane(face, width, height);
  const iris = irisDiscs(f, 1.0, width, height);
  const guard = irisDiscs(f, 1.15, width, height);
  const soft = Math.max(1, f.fw * 0.004);
  blurPlane(eye, soft);
  blurPlane(iris, soft * 0.6);
  blurPlane(guard, soft * 0.6);
  const whites = { ...eye, data: eye.data.slice() };
  subtract(whites, guard);
  for (let i = 0; i < iris.data.length; i += 1) iris.data[i] *= eye.data[i];
  return { iris, whites };
}

function lipPlane(face: readonly Landmark[], f: Frame, gate: Plane, width: number, height: number): Plane {
  const lips = newPlane(width, height);
  const rings = ringsOf(face);
  fillPolygon(lips, grow(ring(face, rings.lipsOuter, width, height), 0.97, 0.95));
  const mouth = newPlane(width, height);
  fillPolygon(mouth, grow(ring(face, rings.lipsInner, width, height), 1.1, 1.3));
  blurPlane(lips, Math.max(1, f.fw * 0.004));
  blurPlane(mouth, Math.max(1, f.fw * 0.004));
  subtract(lips, mouth);
  for (let i = 0; i < lips.data.length; i += 1) lips.data[i] *= gate.data[i];
  return lips;
}

/** The skin weight before the broad R6 protection, minus a tight cut-out of eyes, brows and lips: wrinkle regions may reach right up to them. */
function wrinkleGate(face: readonly Landmark[], open: Plane, f: Frame): Plane {
  const { width, height } = open;
  const hole = newPlane(width, height);
  const rings = ringsOf(face);
  for (const eye of rings.eyes) fillPolygon(hole, grow(ring(face, eye, width, height), 1.08, 1.5));
  for (const brow of [rings.brows[1], rings.brows[0]]) fillPolygon(hole, grow(ring(face, brow, width, height), 1.02, 1.3));
  fillPolygon(hole, grow(ring(face, rings.lipsOuter, width, height), 1.08, 1.15));
  blurPlane(hole, Math.max(1, f.fw * 0.006));
  const gate = newPlane(width, height);
  for (let i = 0; i < gate.data.length; i += 1) gate.data[i] = open.data[i] * Math.max(0, 1 - hole.data[i] * 1.6);
  return gate;
}

/** Skin-only regions are cut by the gate, so hair, eyes, brows and lips never enter them. */
function paint(width: number, height: number, polygons: readonly (readonly Pt[])[], skin: Plane, feather: number): Plane {
  const plane = newPlane(width, height);
  for (const polygon of polygons) fillPolygon(plane, polygon);
  blurPlane(plane, feather);
  for (let i = 0; i < plane.data.length; i += 1) plane.data[i] *= skin.data[i];
  return plane;
}

export function buildRegions(face: readonly Landmark[], open: Plane, lipGate: Plane, width: number, height: number): RegionPlanes {
  const f = frameOf(face, width, height);
  const skin = wrinkleGate(face, open, f);
  const feather = Math.max(1, faceWidth(face) * width * 0.02);
  const { smile, marionette } = foldPolygons(f);
  const crow = [0, 1].map((s) => crowPolygon(f, f.topo.eyeOuter[s], f.topo.eyeInner[s]));
  return {
    forehead: paint(width, height, [foreheadPolygon(f)], skin, feather),
    glabella: paint(width, height, [glabellaPolygon(f)], skin, feather),
    crow: paint(width, height, crow, skin, feather),
    smile: paint(width, height, smile, skin, feather),
    marionette: paint(width, height, marionette, skin, feather),
    lips: lipPlane(face, f, lipGate, width, height),
    ...eyeParts(face, f, width, height),
  };
}
