import { test } from "node:test";
import assert from "node:assert/strict";
import { rasterizeLocalMask, type LocalMask } from "../ui/src/lib/retouch/localMask.ts";
import { createLocalAdjustment } from "../ui/src/lib/retouch/localRecipe.ts";
import { readRecipe, DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";
import {
  MASK_SIZE, SEGMENT_CLASSES, type DetectionResult, type SegmentationMasks,
} from "../ui/src/lib/retouch/detectTypes.ts";
import { semanticField, snapshotPersonSemanticData } from "../ui/src/lib/retouch/semanticMask.ts";

function segmentationClasses(background: (u: number, v: number) => number, human: (u: number, v: number) => number): SegmentationMasks {
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(MASK_SIZE * MASK_SIZE));
  for (let y = 0; y < MASK_SIZE; y += 1) for (let x = 0; x < MASK_SIZE; x += 1) {
    const i = y * MASK_SIZE + x;
    const u = (x + 0.5) / MASK_SIZE, v = (y + 0.5) / MASK_SIZE;
    classes[0][i] = background(u, v);
    classes[1][i] = human(u, v);
    classes[2][i] = human(u, v);
    classes[3][i] = human(u, v);
  }
  return { width: MASK_SIZE, height: MASK_SIZE, classes };
}

test("individual masks keep crop segmentation in image coordinates", () => {
  const face = Array.from({ length: 478 }, () => ({ x: 0.25, y: 0.5, z: 0 }));
  const segmentation = segmentationClasses(() => 1, () => 0);
  const cropMask = segmentationClasses(() => 0, () => 1);
  const result = { faces: [face], poses: [], segmentation,
    faceSegmentations: [{ faceIndex: 0, crop: { left: 0.1, top: 0.25, width: 0.3, height: 0.5 }, masks: cropMask }] } as DetectionResult;
  const data = snapshotPersonSemanticData(result, 0);
  const raster = semanticField("person-0", data, 100, 100);
  assert.ok(raster[50 * 100 + 15] > 0.99);
  assert.equal(raster[50 * 100 + 80], 0);
});

test("individual masks protect an overlapping face after a recipe round trip", () => {
  const faceAt = (cx: number) => Array.from({ length: 478 }, (_, index) => ({
    x: cx + Math.cos(index) * 0.02, y: 0.5 + Math.sin(index) * 0.02, z: 0,
  }));
  const result = { faces: [faceAt(0.25), faceAt(0.27)], poses: [], segmentation: segmentationClasses(() => 0, () => 1) } as DetectionResult;
  const created = createLocalAdjustment("semantic", "person", { target: "person-0", data: snapshotPersonSemanticData(result, 0) });
  const restored = readRecipe(JSON.parse(JSON.stringify({ ...DEFAULT_RECIPE, locals: [created] }))).locals[0];
  const raster = rasterizeLocalMask(restored.mask as LocalMask, 100, 100);
  assert.ok(raster[50 * 100 + 30] > 0.99);
  assert.equal(raster[50 * 100 + 27], 0);
});
