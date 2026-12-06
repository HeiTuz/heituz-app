import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDetectionResult, freezeResult, resultTransferList } from "../ui/src/lib/retouch/detectResult.ts";
import { MASK_SIZE, SEGMENT_CLASSES, type DetectionResult, type Landmark, type RawDetection, type SegmentationMasks } from "../ui/src/lib/retouch/detectTypes.ts";
import { FACE_CROP_BLEND, cropWeight, createClassSampler, faceCropRect, selectFaceCrops } from "../ui/src/lib/retouch/faceSegmentation.ts";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_INNER, LIPS_OUTER } from "../ui/src/lib/retouch/skinGeometry.ts";
import { buildSkinMasks } from "../ui/src/lib/retouch/skinMask.ts";

const CLASS = Object.fromEntries(SEGMENT_CLASSES.map((name, index) => [name, index])) as Record<(typeof SEGMENT_CLASSES)[number], number>;

function onRing(points: Landmark[], indices: number[], cx: number, cy: number, rx: number, ry: number) {
  indices.forEach((index, k) => {
    const a = (k / indices.length) * Math.PI * 2;
    points[index] = { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, z: 0 };
  });
}

/** A face centered at (cx, cy) whose oval is 2*rx wide and 2*ry tall, in image fractions. */
function face(cx: number, cy: number, rx: number, ry: number): Landmark[] {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: cx, y: cy, z: 0 }));
  onRing(points, FACE_OVAL, cx, cy, rx, ry);
  onRing(points, EYE_RIGHT, cx - rx * 0.2, cy - ry * 0.15, rx * 0.2, ry * 0.06);
  onRing(points, EYE_LEFT, cx + rx * 0.2, cy - ry * 0.15, rx * 0.2, ry * 0.06);
  onRing(points, BROW_RIGHT, cx - rx * 0.2, cy - ry * 0.3, rx * 0.25, ry * 0.03);
  onRing(points, BROW_LEFT, cx + rx * 0.2, cy - ry * 0.3, rx * 0.25, ry * 0.03);
  onRing(points, LIPS_OUTER, cx, cy + ry * 0.4, rx * 0.35, ry * 0.1);
  onRing(points, LIPS_INNER, cx, cy + ry * 0.4, rx * 0.25, 0.001);
  return points;
}

function masks(fill: Partial<Record<(typeof SEGMENT_CLASSES)[number], number>>, size = MASK_SIZE): SegmentationMasks {
  return { width: size, height: size, classes: SEGMENT_CLASSES.map((name) => new Float32Array(size * size).fill(fill[name] ?? 0)) };
}

const SQUARE = { width: 1000, height: 1000 };

describe("face crop geometry", () => {
  it("makes a pixel-square crop twice the longer face side, centered on the face", () => {
    const crop = faceCropRect({ left: 0.4, top: 0.4, width: 0.1, height: 0.2 }, { width: 2000, height: 1000 });
    assert.ok(Math.abs(crop.width * 2000 - 400) < 1e-9 && Math.abs(crop.height * 1000 - 400) < 1e-9);
    assert.ok(Math.abs((crop.left + crop.width / 2) - 0.45) < 1e-9 && Math.abs((crop.top + crop.height / 2) - 0.5) < 1e-9);
  });

  it("shifts the crop inside the image and keeps it square, shrinking only to the short side", () => {
    const corner = faceCropRect({ left: 0, top: 0, width: 0.1, height: 0.1 }, SQUARE);
    assert.deepEqual(corner, { left: 0, top: 0, width: 0.2, height: 0.2 });
    const far = faceCropRect({ left: 0.95, top: 0.95, width: 0.05, height: 0.05 }, SQUARE);
    assert.ok(Math.abs(far.left + far.width - 1) < 1e-9 && Math.abs(far.top + far.height - 1) < 1e-9);
    const wide = faceCropRect({ left: 0.1, top: 0.1, width: 0.3, height: 0.3 }, { width: 3000, height: 600 });
    assert.ok(Math.abs(wide.height - 1) < 1e-9 && Math.abs(wide.width * 3000 - 600) < 1e-9 && wide.top === 0);
  });

  it("selects only small faces, in order, at most four", () => {
    const small = (x: number) => face(x, 0.5, 0.04, 0.05);
    const big = face(0.5, 0.5, 0.3, 0.35);
    const picked = selectFaceCrops([big, small(0.1), small(0.2), small(0.3), small(0.4), small(0.5), small(0.6)], SQUARE, 4);
    assert.deepEqual(picked.map((item) => item.faceIndex), [1, 2, 3, 4]);
    assert.deepEqual(selectFaceCrops([big], SQUARE, 4), []);
    assert.deepEqual(selectFaceCrops([face(0.5, 0.5, 0.1, 0.1).slice(0, 100)], SQUARE, 4), []);
  });

  it("leaves a small face on the global map when the image side is too short to hold its box", () => {
    const wide = { width: 1200, height: 200 };
    const box = { left: 0.375, top: 0.25, width: 0.25, height: 0.5 };
    const cut = faceCropRect(box, wide);
    assert.ok(cut.height * wide.height === 200 && cut.width * wide.width < box.width * wide.width);
    assert.deepEqual(selectFaceCrops([face(0.5, 0.5, 0.125, 0.25)], wide, 4), []);

    const fits = selectFaceCrops([face(0.5, 0.5, 0.04, 0.2)], wide, 4);
    assert.deepEqual(fits.map((item) => item.faceIndex), [0]);
  });

  it("keeps a crop whose side equals the face box", () => {
    const wide = { width: 1200, height: 200 };
    const picked = selectFaceCrops([face(0.5, 0.5, 100 / 1200, 100 / 200)], wide, 4);
    assert.equal(picked.length, 1);
    assert.equal(picked[0].crop.width * wide.width, 200);
  });
});

describe("crop sampling", () => {
  const crop = { left: 0.25, top: 0.25, width: 0.5, height: 0.5 };

  it("weights 1 inside the blend band, 0 at an interior edge and outside, rising smoothly between", () => {
    assert.equal(cropWeight(crop, 0.5, 0.5), 1);
    assert.equal(cropWeight(crop, 0.25, 0.5), 0);
    assert.equal(cropWeight(crop, 0.1, 0.5), 0);
    const ramp = [0.01, 0.25, 0.5, 0.75, 1].map((f) => cropWeight(crop, 0.25 + f * FACE_CROP_BLEND * 0.5, 0.5));
    assert.ok(ramp.every((w, i) => i === 0 || w >= ramp[i - 1]) && ramp[0] < 0.01 && ramp[4] > 0.4);
    assert.equal(cropWeight(crop, 0.25 + FACE_CROP_BLEND, 0.5), 1);
  });

  it("does not fade along an edge that is the image border", () => {
    const corner = { left: 0, top: 0, width: 0.4, height: 0.4 };
    assert.equal(cropWeight(corner, 0.001, 0.2), 1);
    assert.equal(cropWeight(corner, 0.2, 0.001), 1);
    assert.ok(cropWeight(corner, 0.4 - 0.001, 0.2) < 0.01);
  });

  const detection = (withCrop: boolean, faceIndex = 0): DetectionResult => ({
    imageId: "x", original: SQUARE, input: SQUARE, kinds: ["face", "segmentation"],
    faces: [face(0.5, 0.5, 0.04, 0.05), face(0.8, 0.8, 0.04, 0.05)], poses: null,
    segmentation: masks({ faceSkin: 0.2 }),
    ...(withCrop ? { faceSegmentations: [{ faceIndex, crop, masks: masks({ faceSkin: 0.9 }) }] } : {}),
  });

  it("uses the crop probability inside, the global one outside and a value between them in the fade", () => {
    const sample = createClassSampler(detection(true), 0);
    assert.ok(Math.abs(sample(CLASS.faceSkin, 0.5, 0.5) - 0.9) < 1e-6);
    assert.ok(Math.abs(sample(CLASS.faceSkin, 0.9, 0.1) - 0.2) < 1e-6);
    const edge = sample(CLASS.faceSkin, 0.25 + 0.5 * FACE_CROP_BLEND * 0.5, 0.5);
    assert.ok(edge > 0.2 && edge < 0.9);
    assert.ok(Math.abs(sample(CLASS.faceSkin, 0.25, 0.5) - 0.2) < 1e-6);
  });

  it("reads the crop only for the selected face", () => {
    const other = createClassSampler(detection(true, 1), 0);
    assert.ok(Math.abs(other(CLASS.faceSkin, 0.5, 0.5) - 0.2) < 1e-6);
    const own = createClassSampler(detection(true, 1), 1);
    assert.ok(Math.abs(own(CLASS.faceSkin, 0.5, 0.5) - 0.9) < 1e-6);
  });

  it("interpolates the crop map bilinearly", () => {
    const ramp = masks({});
    for (let y = 0; y < ramp.height; y += 1) for (let x = 0; x < ramp.width; x += 1) ramp.classes[CLASS.faceSkin][y * ramp.width + x] = x / (ramp.width - 1);
    const d = detection(true);
    const sample = createClassSampler({ ...d, faceSegmentations: [{ faceIndex: 0, crop, masks: ramp }] }, 0);
    assert.ok(Math.abs(sample(CLASS.faceSkin, 0.5, 0.5) - 0.5) < 0.01);
    assert.ok(sample(CLASS.faceSkin, 0.6, 0.5) > sample(CLASS.faceSkin, 0.4, 0.5));
  });

  it("is the plain global sampler without a crop", () => {
    const d = detection(false);
    const sample = createClassSampler(d, 0);
    assert.ok(Math.abs(sample(CLASS.faceSkin, 0.5, 0.5) - 0.2) < 1e-6);
    assert.equal(createClassSampler({ ...d, segmentation: null }, 0)(CLASS.faceSkin, 0.5, 0.5), 0);
  });
});

describe("result plumbing", () => {
  const raw = (withCrop: boolean): RawDetection => ({
    faces: [face(0.5, 0.5, 0.04, 0.05)], poses: [],
    segmentation: masks({ faceSkin: 0.5 }, 512),
    ...(withCrop ? { faceSegmentations: [{ faceIndex: 0, crop: { left: 0.3, top: 0.3, width: 0.4, height: 0.4 }, masks: masks({ faceSkin: 0.7 }, 300) }] } : {}),
  });
  const build = (withCrop: boolean, kinds: ("face" | "segmentation")[] = ["face", "segmentation"]) =>
    buildDetectionResult({ imageId: "i", original: SQUARE, input: SQUARE, kinds, raw: raw(withCrop) });

  it("keeps the crop masks on the 256 grid and omits the key when there is no crop", () => {
    const result = build(true);
    assert.equal(result.faceSegmentations?.[0].masks.width, MASK_SIZE);
    assert.equal(result.faceSegmentations?.[0].masks.classes[0].length, MASK_SIZE * MASK_SIZE);
    assert.equal("faceSegmentations" in build(false), false);
    assert.equal("faceSegmentations" in build(true, ["segmentation"]), false);
  });

  it("lists every mask buffer once for transfer, global and crop", () => {
    const list = resultTransferList(build(true));
    assert.equal(list.length, 12);
    assert.equal(new Set(list).size, 12);
    assert.equal(resultTransferList(build(false)).length, 6);
    const result = build(true);
    const shared = result.faceSegmentations![0].masks.classes;
    shared[1] = result.segmentation!.classes[1];
    assert.equal(resultTransferList(result).length, 11);
  });

  it("freezes the crop structure along with the rest of the result", () => {
    const result = freezeResult(build(true));
    const item = result.faceSegmentations![0];
    assert.ok(Object.isFrozen(result.faceSegmentations) && Object.isFrozen(item) && Object.isFrozen(item.crop));
    assert.ok(Object.isFrozen(item.masks) && Object.isFrozen(item.masks.classes));
  });
});

describe("skin masks with a face crop", () => {
  const size = 128;
  const base = (): DetectionResult => ({
    imageId: "x", original: SQUARE, input: SQUARE, kinds: ["face", "segmentation"],
    faces: [face(0.5, 0.5, 0.06, 0.08)], poses: null, segmentation: masks({ background: 1 }),
  });
  const crop = { left: 0.3, top: 0.3, width: 0.4, height: 0.4 };
  const total = (plane: { data: Float32Array }) => plane.data.reduce((a, b) => a + b, 0);

  it("takes skin from the crop where the global map has none, and nothing outside the face oval", () => {
    const d = { ...base(), faceSegmentations: [{ faceIndex: 0, crop, masks: masks({ faceSkin: 1 }) }] };
    const without = buildSkinMasks(base(), 0, "face", size, size);
    const withCrop = buildSkinMasks(d, 0, "face", size, size);
    assert.equal(total(without.skin), 0);
    assert.ok(total(withCrop.skin) > 20);
    assert.equal(withCrop.skin.data[2 * size + 2], 0);
  });

  it("keeps results unchanged when no crop exists", () => {
    const d = { ...base(), segmentation: masks({ faceSkin: 0.8 }) };
    const a = buildSkinMasks(d, 0, "face", size, size);
    const b = buildSkinMasks({ ...d, faceSegmentations: undefined }, 0, "face", size, size);
    assert.deepEqual(Array.from(a.skin.data), Array.from(b.skin.data));
    assert.deepEqual(Array.from(a.eye.data), Array.from(b.eye.data));
  });

  it("leaves pixels outside the crop and the body mask of scope all on the global map", () => {
    const g = { ...base(), segmentation: masks({ bodySkin: 1 }) };
    const d = { ...g, faceSegmentations: [{ faceIndex: 0, crop, masks: masks({ background: 1 }) }] };
    const a = buildSkinMasks(g, 0, "all", size, size);
    const b = buildSkinMasks(d, 0, "all", size, size);
    assert.ok(total(a.skin) > 100);
    assert.ok(Math.abs(total(b.skin) - total(a.skin)) / total(a.skin) < 0.5);
    assert.equal(b.skin.data[2 * size + 2], a.skin.data[2 * size + 2]);
  });

  it("applies the covering gate from the crop to the eye mask", () => {
    const clear = { ...base(), faceSegmentations: [{ faceIndex: 0, crop, masks: masks({ faceSkin: 1 }) }] };
    const covered = { ...base(), faceSegmentations: [{ faceIndex: 0, crop, masks: masks({ faceSkin: 1, others: 1 }) }] };
    const eyes = (d: DetectionResult) => total(buildSkinMasks(d, 0, "face", size, size).eye);
    assert.ok(eyes(clear) > 1);
    assert.equal(eyes(covered), 0);
  });
});
