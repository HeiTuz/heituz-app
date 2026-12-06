import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeResults } from "../ui/src/lib/retouch/detectorClient.ts";
import { SEGMENT_CLASSES, type DetectionResult, type FaceSegmentation, type Landmark, type RawDetection } from "../ui/src/lib/retouch/detectTypes.ts";
import { blobSource, createHarness } from "./_retouchDetectFixture.ts";

type Harness = ReturnType<typeof createHarness>;

function masks(fill: number) {
  return { width: 256, height: 256, classes: SEGMENT_CLASSES.map(() => new Float32Array(256 * 256).fill(fill)) };
}

function crops(): FaceSegmentation[] {
  return [{ faceIndex: 0, crop: { left: 0.25, top: 0.25, width: 0.5, height: 0.5 }, masks: masks(0.9) }];
}

function detection(over: Partial<DetectionResult>): DetectionResult {
  return {
    imageId: "a",
    original: { width: 100, height: 100 },
    input: { width: 100, height: 100 },
    kinds: [],
    faces: null,
    poses: null,
    segmentation: null,
    ...over,
  };
}

function faceList(mark: number): Landmark[][] {
  return [[{ x: mark, y: mark, z: 0 }]];
}

const pose = () => [[{ x: 0.5, y: 0.5, z: 0, visibility: 1 }]];

function addCrops(h: Harness): void {
  const run = h.backend.run.bind(h.backend);
  h.backend.run = async (image, kinds): Promise<RawDetection> => {
    const raw = await run(image, kinds);
    return kinds.includes("face") && kinds.includes("segmentation") ? { ...raw, faceSegmentations: crops() } : raw;
  };
}

test("a body tab first, then a face tab, keeps the crop in the answer and in the cache", async () => {
  const h = createHarness();
  addCrops(h);
  const pose = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["pose"] });
  assert.equal(pose.faceSegmentations, undefined);

  const face = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face", "pose", "segmentation"] });
  assert.deepEqual(h.backend.runs.map((entry) => entry.kinds), [["pose"], ["face", "segmentation"]]);
  assert.equal(face.faceSegmentations?.length, 1, "the merged answer keeps the crop the face run produced");
  assert.ok((face.faceSegmentations?.[0].faceIndex ?? -1) < (face.faces?.length ?? 0), "the crop points at a face in the merged list");

  const again = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face", "pose", "segmentation"] });
  assert.equal(h.backend.runs.length, 2, "the third call is a cache hit");
  assert.equal(again, face);
  assert.equal(again.faceSegmentations?.[0].crop.left, 0.25);
});

test("asking for pose after a face and mask run keeps the crop and drops nothing", async () => {
  const h = createHarness();
  addCrops(h);
  const first = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face", "segmentation"] });
  assert.equal(first.faceSegmentations?.length, 1);

  const withPose = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face", "pose", "segmentation"] });
  assert.deepEqual(h.backend.runs.map((entry) => entry.kinds), [["face", "segmentation"], ["pose"]]);
  assert.equal(withPose.faceSegmentations?.length, 1, "the crop that belongs to the kept face list survives the merge");
  assert.equal(withPose.faces, first.faces, "the pose run did not replace the faces the crop indexes into");

  const narrow = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["pose"] });
  assert.equal(h.backend.runs.length, 2);
  assert.equal(narrow.faceSegmentations?.length, 1);
});

test("face landmarks and the global map asked for in separate runs still end up with a crop", async () => {
  const h = createHarness();
  addCrops(h);
  const landmarksOnly = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face"] });
  assert.equal(landmarksOnly.faceSegmentations, undefined, "one run alone cannot produce a crop");

  const both = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face", "segmentation"] });
  assert.deepEqual(h.backend.runs.map((entry) => entry.kinds), [["face"], ["face", "segmentation"]], "both kinds are asked for together again");
  assert.equal(both.faceSegmentations?.length, 1);
  assert.equal(both.faces?.length, 1);

  const again = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face", "segmentation"] });
  assert.equal(h.backend.runs.length, 2, "the answered pair is remembered, so the next call is a cache hit");
  assert.equal(again.faceSegmentations?.length, 1);
});

test("a merge keeps the crops that belong to the face list it ends up with", () => {
  const cropList: FaceSegmentation[] = [{ faceIndex: 0, crop: { left: 0.1, top: 0.1, width: 0.2, height: 0.2 }, masks: masks(1) }];
  const poseOnly = detection({ kinds: ["pose"], poses: pose() });
  const faceRun = detection({ kinds: ["face", "segmentation"], faces: faceList(1), segmentation: masks(0.5), faceSegmentations: cropList });

  const added = mergeResults(poseOnly, faceRun);
  assert.deepEqual([...added.kinds].sort(), ["face", "pose", "segmentation"]);
  assert.equal(added.faceSegmentations, cropList);

  const replaced = mergeResults(faceRun, detection({ kinds: ["face"], faces: faceList(2) }));
  assert.equal(replaced.faces?.[0][0].x, 2);
  assert.equal("faceSegmentations" in replaced, false);

  const untouched = mergeResults(faceRun, detection({ kinds: ["pose"], poses: pose() }));
  assert.equal(untouched.faces, faceRun.faces);
  assert.equal(untouched.faceSegmentations, cropList);
});
