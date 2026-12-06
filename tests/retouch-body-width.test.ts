import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyBodyWidth, headCircle, poseHead } from "../ui/src/lib/retouch/bodyWidth.ts";
import { SEGMENT_CLASSES, type DetectionResult, type Landmark, type SegmentationMasks } from "../ui/src/lib/retouch/detectTypes.ts";
import { isRecipeNeutral, normalizeBody, readRecipe, DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";
import { composeWarp } from "../ui/src/lib/retouch/warpMap.ts";
import { DEFAULT_FACE } from "../ui/src/lib/retouch/faceKeys.ts";

function point(x: number, y: number, visibility = 1): Landmark {
  return { x, y, z: 0, visibility };
}

function standingPose(): Landmark[] {
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.5, 0));
  pose[0] = point(0.5, 0.16);
  pose[11] = point(0.38, 0.3);
  pose[12] = point(0.62, 0.3);
  pose[23] = point(0.42, 0.55);
  pose[24] = point(0.58, 0.55);
  pose[25] = point(0.42, 0.74);
  pose[26] = point(0.58, 0.74);
  pose[27] = point(0.42, 0.92);
  pose[28] = point(0.58, 0.92);
  return pose;
}

function face(): Landmark[] {
  const marks = Array.from({ length: 478 }, () => point(0.5, 0.16, 1));
  marks[0] = point(0.44, 0.1);
  marks[100] = point(0.56, 0.12);
  marks[200] = point(0.45, 0.24);
  marks[300] = point(0.55, 0.22);
  marks[33] = point(0.46, 0.16);
  marks[263] = point(0.54, 0.16);
  return marks;
}

function personMask(): SegmentationMasks {
  const width = 64;
  const height = 64;
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(width * height));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const nx = (x + 0.5) / width;
      const ny = (y + 0.5) / height;
      const inside = nx >= 0.3 && nx <= 0.72 && ny >= 0.05 && ny <= 0.96;
      classes[0][y * width + x] = inside ? 0 : 1;
    }
  }
  return { width, height, classes };
}

function detection(): DetectionResult {
  return {
    imageId: "body-width",
    original: { width: 800, height: 1200 },
    input: { width: 800, height: 1200 },
    kinds: ["face", "pose", "segmentation"],
    faces: [face()],
    poses: [standingPose()],
    segmentation: personMask(),
  };
}

function sample(data: Float32Array, width: number, x: number, y: number): number {
  const px = Math.max(0, Math.min(width - 1, Math.round(x * width - 0.5)));
  const py = Math.max(0, Math.min((data.length / 2 / width) - 1, Math.round(y * (data.length / 2 / width) - 0.5)));
  return data[(py * width + px) * 2];
}

it("keeps the vertical map when every horizontal key is zero", () => {
  const result = detection();
  const map = bodyDisplacement({ ...DEFAULT_BODY, torso: 0.2, legs: 0.1 });
  const before = map.data.slice();
  applyBodyWidth(map, { ...DEFAULT_BODY, torso: 0.2, legs: 0.1 }, result);
  assert.deepEqual(map.data, before);
  const composed = composeWarp({ ...DEFAULT_BODY, legs: 0.2 }, DEFAULT_FACE, result);
  const plain = composeWarp({ ...DEFAULT_BODY, legs: 0.2 }, DEFAULT_FACE, null);
  assert.ok(composed && plain);
  assert.deepEqual(composed.data, plain.data);
});

it("keeps the head circle and the image edge, and narrows the torso", () => {
  const result = detection();
  const head = headCircle(result.faces?.[0]);
  assert.ok(head);
  const map = bodyDisplacement(DEFAULT_BODY, 128, 160);
  const before = map.data.slice();
  applyBodyWidth(map, { ...DEFAULT_BODY, bodyWidth: 1 }, result);
  const headX = sample(map.data, map.width, head.x, head.y);
  const headBefore = sample(before, map.width, head.x, head.y);
  assert.ok(Math.abs(headX - headBefore) < 0.004, "head moved " + headX + " from " + headBefore);
  // the reference 405 moves the background beside the body too, but never the image edge.
  const edge = sample(map.data, map.width, 0.004, 0.42);
  const edgeBefore = sample(before, map.width, 0.004, 0.42);
  assert.ok(Math.abs(edge - edgeBefore) < 0.002, "image edge moved " + edge);
  const background = sample(map.data, map.width, 0.2, 0.42);
  const backgroundBefore = sample(before, map.width, 0.2, 0.42);
  assert.ok(background < backgroundBefore - 0.004, "background beside the body did not take the shift, " + backgroundBefore + " -> " + background);
  const side = sample(map.data, map.width, 0.62, 0.42);
  const sideBefore = sample(before, map.width, 0.62, 0.42);
  assert.ok(side > sideBefore + 0.004, "torso did not narrow, " + sideBefore + " -> " + side);
});

function bodyWidthMap(faces: Landmark[][], pose: Landmark[] = standingPose()): Float32Array {
  const map = bodyDisplacement(DEFAULT_BODY, 128, 160);
  applyBodyWidth(map, { ...DEFAULT_BODY, bodyWidth: 1 }, { ...detection(), faces, poses: [pose] });
  return map.data;
}

it("spares the head of the person the pose describes, whatever order the faces were listed in", () => {
  const own = face();
  const stranger = face().map((mark) => point(mark.x + 0.3, mark.y + 0.05));
  const alone = bodyWidthMap([own]);
  assert.notDeepEqual(alone, bodyWidthMap([]), "the head circle changes the map, so the comparison below means something");
  assert.deepEqual(bodyWidthMap([stranger, own]), alone, "the stranger listed first must not take the pose person's head");
  assert.deepEqual(bodyWidthMap([own, stranger]), alone);
  const hidden = standingPose();
  hidden[0] = point(0.5, 0.16, 0);
  assert.deepEqual(bodyWidthMap([stranger, own], hidden), bodyWidthMap([]), "several faces and no seen nose: no head is guessed");
  assert.deepEqual(poseHead([own], hidden[0]), headCircle(own), "a single face needs no nose");
});

it("keeps each output row monotonic", () => {
  const map = bodyDisplacement(DEFAULT_BODY, 96, 120);
  applyBodyWidth(map, { ...DEFAULT_BODY, bodyWidth: 1, waistLeft: -1, waistRight: 1, thigh: 1, shank: -1 }, detection());
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 1; x < map.width; x += 1) {
      const previous = map.data[(y * map.width + x - 1) * 2];
      const current = map.data[(y * map.width + x) * 2];
      assert.ok(current + 1e-5 >= previous, "fold at " + x + "," + y);
    }
  }
});

it("needs a pose for every width key and the person mask for the limb widths", () => {
  const map = bodyDisplacement(DEFAULT_BODY, 32, 40);
  const before = map.data.slice();
  applyBodyWidth(map, { ...DEFAULT_BODY, bodyWidth: 1, thigh: 1 }, null);
  applyBodyWidth(map, { ...DEFAULT_BODY, bodyWidth: 1, thigh: 1 }, { ...detection(), poses: [] });
  applyBodyWidth(map, { ...DEFAULT_BODY, thigh: 1 }, { ...detection(), segmentation: null });
  assert.deepEqual(map.data, before);
  applyBodyWidth(map, { ...DEFAULT_BODY, bodyWidth: 1 }, { ...detection(), segmentation: null });
  assert.notDeepEqual(map.data, before);
});

it("restores missing horizontal keys and treats them as an edit", () => {
  const restored = readRecipe({ body: { torso: 0.1, legs: 0 } });
  assert.equal(restored.body.bodyWidth, 0);
  assert.equal(restored.body.shank, 0);
  assert.equal(normalizeBody({ bodyWidth: 4 }).bodyWidth, 1);
  assert.equal(isRecipeNeutral(DEFAULT_RECIPE), true);
  assert.equal(isRecipeNeutral({ ...DEFAULT_RECIPE, body: { ...DEFAULT_BODY, waistLeft: 0.2 } }), false);
});

it("protects the torso centre in version 1 edits while preserving the lower-body field and saved legacy maps", () => {
  const result = detection();
  const legacy = normalizeBody({ bodyWidth: 1 });
  const current = normalizeBody({ ...DEFAULT_BODY, bodyWidth: 1, bodyWidthVersion: 1 });
  const oldMap = bodyDisplacement(DEFAULT_BODY, 128, 160), newMap = bodyDisplacement(DEFAULT_BODY, 128, 160);
  const base = oldMap.data.slice();
  applyBodyWidth(oldMap, legacy, result);
  applyBodyWidth(newMap, current, result);
  const centreBefore = sample(base, 128, 0.58, 0.42);
  const oldShift = sample(oldMap.data, 128, 0.58, 0.42) - centreBefore;
  const newShift = sample(newMap.data, 128, 0.58, 0.42) - centreBefore;
  assert.ok(newShift > 0 && newShift < oldShift * 0.8);
  assert.equal(sample(newMap.data, 128, 0.62, 0.8), sample(oldMap.data, 128, 0.62, 0.8));
  assert.equal(legacy.bodyWidthVersion, undefined);
  const restoredMap = bodyDisplacement(DEFAULT_BODY, 128, 160);
  applyBodyWidth(restoredMap, normalizeBody(JSON.parse(JSON.stringify(legacy))), result);
  assert.deepEqual(restoredMap.data, oldMap.data);
  assert.equal(normalizeBody(JSON.parse(JSON.stringify(current))).bodyWidthVersion, 1);
});

it("centres version 2 on the nose x within a tenth of the shoulder span and keeps version 1 maps", () => {
  const shape = (nose: Landmark | null, version: 1 | 2) => {
    const result = detection();
    const pose = result.poses?.[0];
    assert.ok(pose);
    pose[0] = nose ?? point(0.5, 0.16, 0);
    const map = bodyDisplacement(DEFAULT_BODY, 200, 160);
    applyBodyWidth(map, normalizeBody({ ...DEFAULT_BODY, bodyWidth: 1, bodyWidthVersion: version }), result);
    return map.data;
  };
  const base = bodyDisplacement(DEFAULT_BODY, 200, 160).data;
  const shift = (data: Float32Array, x: number) => sample(data, 200, x, 0.8) - sample(base, 200, x, 0.8);
  assert.deepEqual(shape(point(0.5, 0.16), 2), shape(point(0.5, 0.16), 1));
  assert.deepEqual(shape(null, 2), shape(null, 1));
  // Torso axis 0.5, shoulder span 0.24: the nose at 0.46 moves the zero line to the 0.476 limit, as a nose at 0.3 does.
  assert.ok(shift(shape(point(0.46, 0.16), 1), 0.49) < 0);
  assert.ok(shift(shape(point(0.46, 0.16), 2), 0.49) > 0);
  assert.deepEqual(shape(point(0.46, 0.16), 2), shape(point(0.3, 0.16), 2));
  assert.notDeepEqual(shape(point(0.49, 0.16), 2), shape(point(0.46, 0.16), 2));
  assert.equal(DEFAULT_BODY.bodyWidthVersion, 2);
  assert.equal(normalizeBody({ bodyWidth: 1, bodyWidthVersion: 2 }).bodyWidthVersion, 2);
  assert.equal(normalizeBody({ bodyWidth: 1, bodyWidthVersion: 3 }).bodyWidthVersion, undefined);
});
