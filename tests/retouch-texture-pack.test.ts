import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FACE_LANDMARK_COUNT, SEGMENT_CLASSES, type DetectionResult, type Landmark, type SegmentationMasks,
} from "../ui/src/lib/retouch/detectTypes.ts";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_INNER, LIPS_OUTER } from "../ui/src/lib/retouch/skinGeometry.ts";
import { buildSkinTexturePack, type SkinTextureFace, type SkinTexturePack } from "../ui/src/lib/retouch/skinTexturePack.ts";
import { validSurfaceRegion } from "../ui/src/lib/retouch/skinSurfaceRegion.ts";

interface Spot { cx: number; cy: number; scale: number }
interface Rect { x0: number; x1: number; y0: number; y1: number }
interface Photo { width: number; height: number }

function onRing(points: Landmark[], indices: readonly number[], cx: number, cy: number, rx: number, ry: number, fromTop = false): void {
  indices.forEach((index, k) => {
    const angle = (fromTop ? -Math.PI / 2 : 0) + (k / indices.length) * Math.PI * 2;
    points[index] = { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry, z: 0 };
  });
}

function placeFace(cx: number, cy: number, scale = 1): Landmark[] {
  const points: Landmark[] = Array.from({ length: FACE_LANDMARK_COUNT }, () => ({ x: cx, y: cy, z: 0 }));
  onRing(points, FACE_OVAL, cx, cy, 0.16 * scale, 0.22 * scale, true);
  onRing(points, EYE_RIGHT, cx - 0.06 * scale, cy - 0.06 * scale, 0.035 * scale, 0.014 * scale);
  onRing(points, EYE_LEFT, cx + 0.06 * scale, cy - 0.06 * scale, 0.035 * scale, 0.014 * scale);
  onRing(points, BROW_RIGHT, cx - 0.06 * scale, cy - 0.1 * scale, 0.04 * scale, 0.008 * scale);
  onRing(points, BROW_LEFT, cx + 0.06 * scale, cy - 0.1 * scale, 0.04 * scale, 0.008 * scale);
  onRing(points, LIPS_OUTER, cx, cy + 0.1 * scale, 0.05 * scale, 0.02 * scale);
  onRing(points, LIPS_INNER, cx, cy + 0.1 * scale, 0.035 * scale, 0.004 * scale);
  points[13] = { x: cx, y: cy + 0.098 * scale, z: 0 };
  points[14] = { x: cx, y: cy + 0.102 * scale, z: 0 };
  points[98] = { x: cx - 0.02 * scale, y: cy + 0.04 * scale, z: 0 };
  points[327] = { x: cx + 0.02 * scale, y: cy + 0.04 * scale, z: 0 };
  points[2] = { x: cx, y: cy + 0.05 * scale, z: 0 };
  points[9] = { x: cx, y: cy - 0.12 * scale, z: 0 };
  points[205] = { x: cx - 0.07 * scale, y: cy + 0.04 * scale, z: 0 };
  points[425] = { x: cx + 0.07 * scale, y: cy + 0.04 * scale, z: 0 };
  points[168] = { x: cx, y: cy - 0.04 * scale, z: 0 };
  points[1] = { x: cx, y: cy + 0.01 * scale, z: 0 };
  return points;
}

function segmentation(width: number, height: number, spots: readonly Spot[], body: Rect | null = null, hand: Rect | null = null): SegmentationMasks {
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(width * height));
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const u = (x + 0.5) / width;
    const v = (y + 0.5) / height;
    const onFace = spots.some((spot) => ((u - spot.cx) / (0.17 * spot.scale)) ** 2 + ((v - spot.cy) / (0.24 * spot.scale)) ** 2 < 1);
    const onBody = !!body && u >= body.x0 && u < body.x1 && v >= body.y0 && v < body.y1;
    const onHand = !!hand && u >= hand.x0 && u < hand.x1 && v >= hand.y0 && v < hand.y1;
    classes[onHand || onBody ? 2 : onFace ? 3 : 0][(y * width) + x] = 1;
  }
  return { width, height, classes };
}

function detection(faces: Landmark[][] | null, original: Photo, mask: SegmentationMasks | null): DetectionResult {
  return {
    imageId: "texture", original, input: original, kinds: ["face", "segmentation"], faces, poses: null, segmentation: mask,
  };
}

function expectGrid(width: number, height: number): Photo {
  const scale = Math.min(1, 512 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function tightBox(face: readonly Landmark[]): { minX: number; minY: number; bw: number; bh: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of face) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { minX, minY, bw: maxX - minX, bh: maxY - minY };
}

function redAt(buf: Uint8Array, width: number, height: number, x: number, y: number): number {
  const px = Math.max(0, Math.min(width - 1, Math.round(x * width)));
  const py = Math.max(0, Math.min(height - 1, Math.round(y * height)));
  return buf[(py * width + px) * 4] ?? 0;
}

function assertChannels(buf: Uint8Array, pixels: number): void {
  assert.equal(buf.length, pixels * 4);
  for (let index = 0; index < buf.length; index += 4) {
    assert.ok((buf[index] ?? 0) <= 255);
    assert.equal(buf[index + 1], 0);
    assert.equal(buf[index + 2], 0);
    assert.equal(buf[index + 3], 255);
  }
}

function assertPoreWithinMask(face: SkinTextureFace): void {
  for (let index = 0; index < face.mask.length; index += 4) assert.ok((face.poreMask[index] ?? 0) <= (face.mask[index] ?? 0));
}

const photo: Photo = { width: 128, height: 96 };
const face = placeFace(0.5, 0.5);
const mask = segmentation(32, 32, [{ cx: 0.5, cy: 0.5, scale: 1 }]);

describe("skin texture pack", () => {
  it("returns null for an empty photo, a missing segmentation, or a face that cannot be packed", () => {
    assert.equal(buildSkinTexturePack(null, 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection([], photo, mask), 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection(null, photo, mask), 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection([face], photo, null), 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection([face], { width: 0, height: 10 }, mask), 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection([face], { width: 10, height: Number.NaN }, mask), 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection([face.slice(0, 10)], photo, mask), 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection([Array.from({ length: FACE_LANDMARK_COUNT }, () => ({ x: 0.4, y: 0.4, z: 0 }))], photo, mask), 0, "all"), null);
    const broken = face.map((point, index) => index === 4 ? { x: Number.NaN, y: 0.5, z: 0 } : point);
    assert.equal(buildSkinTexturePack(detection([broken], photo, mask), 0, "face"), null);
    assert.equal(buildSkinTexturePack(detection([face], photo, mask), -1, "face"), null);
    assert.equal(buildSkinTexturePack(detection([face], photo, mask), 1.5, "face"), null);
    assert.equal(buildSkinTexturePack(detection([face], photo, mask), 2, "face"), null);
    const shortMask = segmentation(2, 2, []);
    shortMask.classes[3] = new Float32Array(3);
    assert.equal(buildSkinTexturePack(detection([face], photo, shortMask), 0, "face"), null);
  });

  it("uses an integer aspect grid capped at a long side of 512", () => {
    for (const original of [
      { width: 40, height: 20 }, { width: 20, height: 40 }, { width: 1000, height: 500 },
      { width: 600, height: 1000 }, { width: 0.2, height: 8 }, { width: 1, height: 1 },
    ]) {
      const pack = buildSkinTexturePack(detection([face], original, mask), 0, "face");
      assert.ok(pack, JSON.stringify(original));
      assert.deepEqual({ width: pack.width, height: pack.height }, expectGrid(original.width, original.height));
      assert.ok(Math.max(pack.width, pack.height) <= 512);
      assert.equal(Number.isInteger(pack.width) && pack.width >= 1, true);
      assert.equal(Number.isInteger(pack.height) && pack.height >= 1, true);
    }
  });

  it("keeps the selected face, or every valid face, and leaves body skin out", () => {
    const left = placeFace(0.3, 0.48, 0.85);
    const right = placeFace(0.72, 0.48, 0.85);
    const spots = [{ cx: 0.3, cy: 0.48, scale: 0.85 }, { cx: 0.72, cy: 0.48, scale: 0.85 }];
    const hand = { x0: 0.3, x1: 0.42, y0: 0.42, y1: 0.58 };
    const body = { x0: 0.46, x1: 0.54, y0: 0.84, y1: 0.96 };
    const shared = segmentation(96, 96, spots, body, hand);
    const original = { width: 96, height: 80 };
    const selected = buildSkinTexturePack(detection([left, right, left.slice(0, 12)], original, shared), 0, "face");
    const other = buildSkinTexturePack(detection([left, right, left.slice(0, 12)], original, shared), 1, "face");
    const all = buildSkinTexturePack(detection([left, right, left.slice(0, 12)], original, shared), -1, "all");
    assert.ok(selected && other && all);
    assert.equal(selected.faces.length, 1);
    assert.equal(other.faces.length, 1);
    assert.equal(all.faces.length, 2);
    assert.ok(selected.faces[0].region.left < other.faces[0].region.left);
    assert.equal(all.faces[0].region.left, selected.faces[0].region.left);
    assert.equal(all.faces[1].region.left, other.faces[0].region.left);
    assert.ok(redAt(all.faces[0].mask, all.width, all.height, 0.24, 0.51) > 100);
    assert.equal(redAt(all.faces[0].mask, all.width, all.height, 0.78, 0.51), 0);
    assert.equal(redAt(all.faces[1].mask, all.width, all.height, 0.24, 0.51), 0);
    assert.ok(redAt(all.faces[1].mask, all.width, all.height, 0.78, 0.51) > 100);
    assert.equal(redAt(selected.faces[0].mask, selected.width, selected.height, 0.78, 0.51), 0);
    assert.equal(redAt(other.faces[0].mask, other.width, other.height, 0.24, 0.51), 0);
    assert.equal(redAt(all.faces[0].mask, all.width, all.height, 0.36, 0.5), 0);
    assert.equal(redAt(all.faces[0].poreMask, all.width, all.height, 0.36, 0.5), 0);
    assert.equal(redAt(all.extraMask, all.width, all.height, 0.36, 0.5), 0);
    assert.equal(redAt(all.faces[0].mask, all.width, all.height, 0.5, 0.9), 0);
    assert.equal(redAt(all.faces[1].mask, all.width, all.height, 0.5, 0.9), 0);
    assert.equal(redAt(all.extraMask, all.width, all.height, 0.5, 0.9), 0);
  });

  it("expands each landmark box by six percent on every side and clamps it inside the image", () => {
    const inside = placeFace(0.5, 0.5, 0.8);
    const insideMask = segmentation(32, 32, [{ cx: 0.5, cy: 0.5, scale: 0.8 }]);
    const pack = buildSkinTexturePack(detection([inside], { width: 64, height: 64 }, insideMask), 0, "face");
    assert.ok(pack);
    const box = tightBox(inside);
    assert.ok(box.minX - box.bw * 0.06 >= 0 && box.minY - box.bh * 0.06 >= 0);
    assert.ok(Math.abs(pack.faces[0].region.width - box.bw * 1.12) < 1e-9);
    assert.ok(Math.abs(pack.faces[0].region.height - box.bh * 1.12) < 1e-9);
    assert.ok(Math.abs(pack.faces[0].region.left - (box.minX - box.bw * 0.06)) < 1e-9);
    assert.ok(Math.abs(pack.faces[0].region.top - (box.minY - box.bh * 0.06)) < 1e-9);
    assert.equal(validSurfaceRegion(pack.faces[0].region), true);
    const shifted = inside.map((point) => ({ ...point, x: point.x - 0.45 }));
    const clamped = buildSkinTexturePack(detection([shifted], { width: 64, height: 64 }, insideMask), 0, "face");
    assert.ok(clamped);
    assert.equal(clamped.faces[0].region.left, 0);
    assert.ok(clamped.faces[0].region.width < tightBox(shifted).bw * 1.12);
    assert.equal(validSurfaceRegion(clamped.faces[0].region), true);
  });

  it("stores RGBA8 planes, zeroes protected zones, and fades pores away from the lobes", () => {
    const original = { width: 160, height: 128 };
    const pack = buildSkinTexturePack(detection([face], original, segmentation(64, 64, [{ cx: 0.5, cy: 0.5, scale: 1 }])), 0, "face");
    assert.ok(pack);
    const pixels = pack.width * pack.height;
    assertChannels(pack.extraMask, pixels);
    assertChannels(pack.faces[0].mask, pixels);
    assertChannels(pack.faces[0].poreMask, pixels);
    assertPoreWithinMask(pack.faces[0]);
    for (const [x, y] of [[0.44, 0.44], [0.56, 0.44], [0.44, 0.4], [0.56, 0.4], [0.5, 0.6], [0.48, 0.54], [0.08, 0.08]]) {
      assert.equal(redAt(pack.faces[0].mask, pack.width, pack.height, x, y), 0, "mask " + x + "," + y);
      assert.equal(redAt(pack.faces[0].poreMask, pack.width, pack.height, x, y), 0, "pore " + x + "," + y);
    }
    const cheekMask = redAt(pack.faces[0].mask, pack.width, pack.height, 0.43, 0.54);
    const edgeMask = redAt(pack.faces[0].mask, pack.width, pack.height, 0.36, 0.5);
    const cheek = redAt(pack.faces[0].poreMask, pack.width, pack.height, 0.43, 0.54);
    const edge = redAt(pack.faces[0].poreMask, pack.width, pack.height, 0.36, 0.5);
    assert.ok(cheekMask > 180, "cheek mask " + cheekMask);
    assert.ok(edgeMask > 40, "edge mask " + edgeMask);
    assert.ok(cheek > edge * 2, "cheek " + cheek + " edge " + edge);
    assert.equal(redAt(pack.extraMask, pack.width, pack.height, 0.5, 0.5), 255);
    assert.equal(redAt(pack.extraMask, pack.width, pack.height, 0.02, 0.02), 0);
    const classes = SEGMENT_CLASSES.map(() => new Float32Array(4));
    const quad = classes[3];
    assert.ok(quad);
    quad[1] = 1;
    quad[3] = 1;
    const tiny = buildSkinTexturePack(detection([face], { width: 1, height: 1 }, { width: 2, height: 2, classes }), 0, "face");
    assert.ok(tiny);
    assert.deepEqual([...tiny.extraMask], [128, 0, 0, 255]);
  });

  it("stays finite across face sizes and repeats the same packet without sharing buffers", () => {
    const packs: SkinTexturePack[] = [];
    for (const scale of [0.25, 1, 1.8]) {
      const sized = placeFace(0.5, 0.5, scale);
      const pack = buildSkinTexturePack(detection([sized], { width: 48, height: 36 }, segmentation(24, 24, [{ cx: 0.5, cy: 0.5, scale }])), 0, "face");
      assert.ok(pack, "scale " + scale);
      packs.push(pack);
      const region = pack.faces[0].region;
      for (const value of [region.left, region.top, region.width, region.height]) assert.equal(Number.isFinite(value) && value >= 0 && value <= 1, true);
      assert.ok(region.left + region.width <= 1 && region.top + region.height <= 1);
      assert.equal(validSurfaceRegion(region), true);
      assertChannels(pack.extraMask, pack.width * pack.height);
      assertChannels(pack.faces[0].mask, pack.width * pack.height);
      assertChannels(pack.faces[0].poreMask, pack.width * pack.height);
      assertPoreWithinMask(pack.faces[0]);
    }
    const again = buildSkinTexturePack(detection([placeFace(0.5, 0.5, 1)], { width: 48, height: 36 }, segmentation(24, 24, [{ cx: 0.5, cy: 0.5, scale: 1 }])), 0, "face");
    const first = packs[1];
    assert.ok(again && first);
    assert.deepEqual(again.faces[0].region, first.faces[0].region);
    assert.deepEqual(again.extraMask, first.extraMask);
    assert.deepEqual(again.faces[0].mask, first.faces[0].mask);
    assert.deepEqual(again.faces[0].poreMask, first.faces[0].poreMask);
    assert.notEqual(again.extraMask, first.extraMask);
    assert.notEqual(again.faces[0].mask, first.faces[0].mask);
    const before = again.faces[0].mask[0];
    again.faces[0].mask[0] = before === 0 ? 1 : 0;
    assert.equal(first.faces[0].mask[0], before);
    assert.ok(first.faces[0].poreMask.some((value, index) => index % 4 === 0 && value > 0));
    assert.ok(first.faces[0].poreMask.some((value, index) => index % 4 === 0 && value < (first.faces[0].mask[index] ?? 0)));
  });
});
