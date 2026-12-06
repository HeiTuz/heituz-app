import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createLocalMask, normalizeLocalMask, rasterizeLocalMask, type LocalMask, type SemanticMask,
} from "../ui/src/lib/retouch/localMask.ts";
import { createLocalAdjustment, localActive, semanticApplyBlock, DEFAULT_LOCAL_EFFECTS } from "../ui/src/lib/retouch/localRecipe.ts";
import { readRecipe, DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";
import {
  MASK_SIZE, SEGMENT_CLASSES, type DetectionResult, type DetectKind, type SegmentationMasks,
} from "../ui/src/lib/retouch/detectTypes.ts";
import {
  buildSemanticSnapshot, createSemanticMask, determinePresence, semanticDigest, semanticField, semanticHasData, snapshotSemanticData, snapshotPersonSemanticData, warpFieldKey,
  type SemanticSource, type WarpField,
} from "../ui/src/lib/retouch/semanticMask.ts";

const W = 40, H = 40;

function segmentation(backgroundAt: (u: number, v: number) => number, width = MASK_SIZE, height = MASK_SIZE): SegmentationMasks {
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(width * height));
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    classes[0][y * width + x] = backgroundAt((x + 0.5) / width, (y + 0.5) / height);
  }
  return { width, height, classes };
}

function identityWarp(size = 8): WarpField {
  const data = new Float32Array(size * size * 2);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    data[(y * size + x) * 2] = (x + 0.5) / size;
    data[(y * size + x) * 2 + 1] = (y + 0.5) / size;
  }
  return { data, width: size, height: size };
}

function shiftWarp(size = 8, shift = 0.1): WarpField {
  const data = new Float32Array(size * size * 2);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    data[(y * size + x) * 2] = Math.min(1, (x + 0.5) / size + shift);
    data[(y * size + x) * 2 + 1] = (y + 0.5) / size;
  }
  return { data, width: size, height: size };
}

function semantic(target: "person" | "background", seg: SegmentationMasks): SemanticMask {
  const created = createLocalAdjustment("semantic", "s", { target, data: snapshotSemanticData(seg) });
  return created.mask as SemanticMask;
}

function segmentationClasses(background: (u: number, v: number) => number, human: (u: number, v: number) => number, clothes: (u: number, v: number) => number = () => 0): SegmentationMasks {
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(MASK_SIZE * MASK_SIZE));
  for (let y = 0; y < MASK_SIZE; y += 1) for (let x = 0; x < MASK_SIZE; x += 1) {
    const i = y * MASK_SIZE + x;
    const u = (x + 0.5) / MASK_SIZE, v = (y + 0.5) / MASK_SIZE;
    classes[0][i] = background(u, v);
    classes[1][i] = human(u, v);
    classes[2][i] = human(u, v);
    classes[3][i] = human(u, v);
    classes[4][i] = clothes(u, v);
  }
  return { width: MASK_SIZE, height: MASK_SIZE, classes };
}

const at = (m: Uint8Array, w: number, x: number, y: number) => m[y * w + x];

test("individual person snapshots preserve face scope and serialize", () => {
  const seg = segmentation(() => 0);
  const face = [{ x: 0.5, y: 0.5, z: 0 }, { x: 0.55, y: 0.5, z: 0 }];
  const result = { faces: [face], poses: [], segmentation: seg } as DetectionResult;
  const data = snapshotPersonSemanticData(result, 0);
  assert.ok(data.length > 0);
  const mask = createSemanticMask("person-0");
  mask.data = data;
  const raster = semanticField("person-0", data, 40, 40);
  assert.ok(raster.some((value) => value > 0.9));
  assert.equal(raster[20 * 40 + 1], 1);
  const parsed = normalizeLocalMask({ type: "semantic", target: "person-0", data });
  assert.equal(parsed?.type === "semantic" && parsed.target, "person-0");
});

test("person and background are complements of one stored map", () => {
  const seg = segmentation((u) => (u > 0.5 ? 0.2 : 0.8));
  const person = rasterizeLocalMask(semantic("person", seg) as unknown as LocalMask, W, H);
  const background = rasterizeLocalMask(semantic("background", seg) as unknown as LocalMask, W, H);
  for (let i = 0; i < person.length; i += 1) assert.ok(Math.abs(person[i] + background[i] - 255) <= 1);
  assert.equal(at(background, W, 10, 20), Math.round(0.8 * 255));
  assert.equal(at(person, W, 10, 20), Math.round(0.2 * 255));
  assert.equal(at(background, W, 30, 20), Math.round(0.2 * 255));
});

test("probabilities pass through without a hard cut", () => {
  const seg = segmentation((u) => Math.min(1, Math.max(0, 0.3 + (u - 0.25) * 0.8)));
  const person = rasterizeLocalMask(semantic("person", seg) as unknown as LocalMask, W, H);
  const values = new Set(Array.from(person));
  assert.ok(values.size > 16);
  for (let x = 1; x < W; x += 1) assert.ok(person[20 * W + x] <= person[20 * W + x - 1]);
  assert.ok(at(person, W, 2, 20) > 128 && 128 > at(person, W, W - 2, 20));
});

test("non-square rasters keep normalised coverage", () => {
  const seg = segmentation((u) => (u > 0.5 ? 1 : 0));
  const width = 60, height = 30;
  const background = rasterizeLocalMask(semantic("background", seg) as unknown as LocalMask, width, height);
  assert.equal(background.length, width * height);
  assert.equal(at(background, width, 40, 15), 255);
  assert.equal(at(background, width, 20, 15), 0);
  const person = rasterizeLocalMask(semantic("person", seg) as unknown as LocalMask, width, height);
  assert.equal(at(person, width, 40, 15), 0);
});

test("an identity warp map leaves the mask unchanged", () => {
  const seg = segmentation((u, v) => (u > 0.5 ? 1 : v > 0.5 ? 0.5 : 0));
  const mask = semantic("background", seg) as unknown as LocalMask;
  assert.deepEqual(rasterizeLocalMask(mask, 32, 32, identityWarp()), rasterizeLocalMask(mask, 32, 32));
});

test("a shifted warp map moves the mask with the warped image", () => {
  const seg = segmentation((u) => (u > 0.5 ? 1 : 0));
  const mask = semantic("background", seg) as unknown as LocalMask;
  const shifted = rasterizeLocalMask(mask, 32, 32, shiftWarp());
  assert.equal(at(shifted, 32, 14, 16), 255);
  assert.equal(at(shifted, 32, 11, 16), 0);
  assert.equal(at(rasterizeLocalMask(mask, 32, 32), 32, 14, 16), 0);
});

test("empty masks stay empty, inactive and never claim success", () => {
  const empty = createLocalAdjustment("semantic", "s", { target: "person" });
  empty.effects = { ...DEFAULT_LOCAL_EFFECTS, exposure: 1 };
  empty.strength = 100;
  assert.equal(localActive(empty), false);
  assert.equal(rasterizeLocalMask(empty.mask as LocalMask, W, H).every((v) => v === 0), true);
  assert.equal(semanticHasData(""), false);
  assert.equal(semanticHasData("not base64!!"), false);
  assert.equal(semanticDigest(""), "");
  const restored = normalizeLocalMask({ type: "semantic", target: "person", data: "not base64!!" });
  assert.deepEqual(restored, { type: "semantic", target: "person", presence: "person", feather: 0, invert: false, data: "", digest: "" });
});

test("snapshots survive a JSON round trip through the recipe", () => {
  const seg = segmentation((u) => (u > 0.5 ? 0.9 : 0.1));
  const created = createLocalAdjustment("semantic", "s1", { target: "background", data: snapshotSemanticData(seg) });
  created.effects = { ...DEFAULT_LOCAL_EFFECTS, contrast: 10 };
  const saved = readRecipe(JSON.parse(JSON.stringify({ ...DEFAULT_RECIPE, locals: [created] })));
  const restored = saved.locals[0].mask as SemanticMask;
  assert.equal(restored.type, "semantic");
  assert.equal(restored.target, "background");
  assert.equal(restored.digest, semanticDigest(restored.data));
  assert.deepEqual(rasterizeLocalMask(restored as unknown as LocalMask, W, H), rasterizeLocalMask(created.mask as LocalMask, W, H));
  assert.equal(localActive(saved.locals[0]), true);
});

test("normalizeLocalMask validates semantic masks", () => {
  assert.equal(normalizeLocalMask({ type: "semantic", target: "hand" }), null);
  const data = snapshotSemanticData(segmentation(() => 0.4));
  const mask = normalizeLocalMask({ type: "semantic", target: "background", data, feather: 300, invert: 1 });
  assert.equal((mask as SemanticMask).target, "background");
  assert.equal((mask as SemanticMask).feather, 100);
  assert.equal((mask as SemanticMask).invert, false);
  assert.equal((mask as SemanticMask).digest, semanticDigest(data));
  const inverted = normalizeLocalMask({ type: "semantic", target: "background", data, invert: true });
  assert.equal((inverted as SemanticMask).invert, true);
  assert.equal((mask as SemanticMask).digest, semanticDigest(data));
});

test("small segmentation inputs are resampled to the 256 grid", () => {
  const data = snapshotSemanticData(segmentation(() => 0.5, 128, 128));
  assert.equal(data.length > 0, true);
  const field = semanticField("background", data, 8, 8);
  for (const value of field) assert.ok(Math.abs(value - 0.5) < 0.02);
});

test("manual masks ignore the warp argument and keep their rasterisation", () => {
  const brush: LocalMask = {
    ...(createLocalMask("brush") as LocalMask),
    strokes: [{ points: [{ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.5 }], size: 0.2, hardness: 1, opacity: 1 }],
  } as LocalMask;
  assert.equal(at(rasterizeLocalMask(brush, W, H, shiftWarp()), W, 20, 20), 255);
  assert.equal(at(rasterizeLocalMask(brush, W, H, shiftWarp()), W, 20, 2), 0);
  const linear = { ...createLocalMask("linear"), from: { x: 0, y: 0.5 }, to: { x: 1, y: 0.5 }, feather: 100 } as LocalMask;
  assert.equal(at(rasterizeLocalMask(linear, W, H, shiftWarp()), W, 20, 20), 131);
  assert.equal(at(rasterizeLocalMask(linear, W, H, shiftWarp()), W, 2, 20), 16);
  const radial = { ...createLocalMask("radial"), center: { x: 0.5, y: 0.5 }, radiusX: 0.25, radiusY: 0.25, feather: 0 } as LocalMask;
  assert.equal(at(rasterizeLocalMask(radial, W, H, shiftWarp()), W, 20, 20), 255);
  assert.equal(at(rasterizeLocalMask(radial, W, H, shiftWarp()), W, 2, 20), 0);
  assert.deepEqual(createSemanticMask("person"), { type: "semantic", target: "person", presence: "person", feather: 0, invert: false, data: "", digest: "" });
});

test("presence is none only with both landmark kinds requested, empty, and human classes under 0.3 everywhere", () => {
  const chartLike = segmentationClasses(() => 0.77, () => 0.299, () => 0.9);
  const portraitLike = segmentationClasses(() => 0.22, () => 0.4);
  assert.equal(determinePresence([], [], chartLike), "none");
  assert.equal(determinePresence([], [], portraitLike), "uncertain");
  assert.equal(determinePresence([[{ x: 0.5, y: 0.5, z: 0 }]], null, chartLike), "person");
  assert.equal(determinePresence([[{ x: 0.5, y: 0.5, z: 0 }]], [], chartLike), "person");
  assert.equal(determinePresence([], [[{ x: 0.5, y: 0.5, z: 0 }]], chartLike), "person");
  const atLimit = segmentationClasses(() => 0.77, (u) => (u < 0.002 ? 0.3 : 0.299));
  assert.equal(determinePresence([], [], atLimit), "uncertain");
  const justUnder = segmentationClasses(() => 0.77, () => 0.2999);
  assert.equal(determinePresence([], [], justUnder), "none");
});

test("clothes-only confidence never counts as human evidence", () => {
  const chartLike = segmentationClasses(() => 0.77, () => 0.1, (u) => (u > 0.5 ? 0.906 : 0));
  assert.equal(determinePresence([], [], chartLike), "none");
});

test("no-person keeps an empty people mask and a full background mask", () => {
  const chartLike = segmentationClasses(() => 0.77, () => 0.299);
  const snapshot = buildSemanticSnapshot({ imageId: "k", original: { width: 100, height: 100 }, input: { width: 100, height: 100 }, kinds: ["face", "pose", "segmentation"], faces: [], poses: [], segmentation: chartLike });
  assert.equal(snapshot?.presence, "none");
  assert.ok(snapshot);
  assert.equal(snapshot.presence, "none");
  assert.equal(semanticField("person", snapshot.data, 20, 10, undefined, "none").every((v) => v === 0), true);
  assert.equal(semanticField("background", snapshot.data, 20, 10, undefined, "none").every((v) => v === 1), true);
  const person = createLocalAdjustment("semantic", "p", { target: "person", data: snapshot.data, presence: "none" });
  person.effects = { ...DEFAULT_LOCAL_EFFECTS, exposure: 1 };
  assert.equal(localActive(person), false);
  const background = createLocalAdjustment("semantic", "b", { target: "background", data: snapshot.data, presence: "none" });
  background.effects = { ...DEFAULT_LOCAL_EFFECTS, exposure: 1 };
  assert.equal(localActive(background), true);
});

test("none inversion flips the whole mask for all four target/invert combinations", () => {
  const chartLike = segmentationClasses(() => 0.77, () => 0.299);
  const snapshot = buildSemanticSnapshot({ imageId: "k", original: { width: 100, height: 100 }, input: { width: 100, height: 100 }, kinds: ["face", "pose", "segmentation"], faces: [], poses: [], segmentation: chartLike });
  assert.ok(snapshot);
  const init = { data: snapshot.data, presence: "none" as const };
  const personPlain = createLocalAdjustment("semantic", "p", { target: "person", ...init });
  const personInverted = createLocalAdjustment("semantic", "pi", { target: "person", ...init });
  personInverted.mask.invert = true;
  const backgroundPlain = createLocalAdjustment("semantic", "b", { target: "background", ...init });
  const backgroundInverted = createLocalAdjustment("semantic", "bi", { target: "background", ...init });
  backgroundInverted.mask.invert = true;
  for (const local of [personPlain, personInverted, backgroundPlain, backgroundInverted]) local.effects = { ...DEFAULT_LOCAL_EFFECTS, exposure: 1 };
  assert.equal(localActive(personPlain), false);
  assert.equal(localActive(personInverted), true);
  assert.equal(localActive(backgroundPlain), true);
  assert.equal(localActive(backgroundInverted), false);
  assert.equal(rasterizeLocalMask(personInverted.mask as LocalMask, W, H).every((v) => v === 255), true);
  assert.equal(rasterizeLocalMask(backgroundInverted.mask as LocalMask, W, H).every((v) => v === 0), true);
  assert.equal(rasterizeLocalMask(personPlain.mask as LocalMask, W, H).every((v) => v === 0), true);
  assert.equal(rasterizeLocalMask(backgroundPlain.mask as LocalMask, W, H).every((v) => v === 255), true);
  const uncertainInverted = createLocalAdjustment("semantic", "ui", { target: "person", data: snapshotSemanticData(segmentation(() => 0.4)), presence: "uncertain" });
  uncertainInverted.effects = { ...DEFAULT_LOCAL_EFFECTS, exposure: 1 };
  uncertainInverted.mask.invert = true;
  assert.equal(localActive(uncertainInverted), true);
});

test("presence survives normalisation and legacy snapshots stay on raw mapping", () => {
  const restored = normalizeLocalMask({ type: "semantic", target: "person", data: "", presence: "none" });
  assert.equal((restored as SemanticMask).presence, "none");
  const legacy = normalizeLocalMask({ type: "semantic", target: "person", data: "" });
  assert.equal((legacy as SemanticMask).presence, "person");
  const weird = normalizeLocalMask({ type: "semantic", target: "person", data: "", presence: "alien" });
  assert.equal((weird as SemanticMask).presence, "person");
  const data = snapshotSemanticData(segmentation(() => 0.4));
  const masked = normalizeLocalMask({ type: "semantic", target: "background", data, presence: "uncertain" });
  const roundTripped = normalizeLocalMask(JSON.parse(JSON.stringify(masked)));
  assert.equal((roundTripped as SemanticMask).presence, "uncertain");
  assert.equal((roundTripped as SemanticMask).digest, (masked as SemanticMask).digest);
});

test("warpFieldKey tracks the actual displacement data", () => {
  assert.equal(warpFieldKey(identityWarp()), warpFieldKey(identityWarp()));
  assert.notEqual(warpFieldKey(identityWarp()), warpFieldKey(shiftWarp()));
  assert.notEqual(warpFieldKey(identityWarp(8)), warpFieldKey(identityWarp(9)));
});

test("semanticApplyBlock blocks loading, failure and missing data", () => {
  const empty = createLocalAdjustment("semantic", "s");
  const locals = [empty];
  const readyResult: DetectionResult = { imageId: "k", original: { width: 100, height: 100 }, input: { width: 100, height: 100 }, kinds: ["segmentation"] as DetectKind[], faces: null, poses: null, segmentation: segmentation(() => 0.5) };
  const ready: SemanticSource = { status: "ready", result: readyResult };
  const source = (status: SemanticSource["status"], result: DetectionResult | null = null): SemanticSource => ({ status, result });
  assert.equal(semanticApplyBlock([], ready), null);
  assert.equal(semanticApplyBlock([createLocalAdjustment("brush", "b")], source("idle")), null);
  assert.equal(semanticApplyBlock(locals, source("loading")), "loading");
  assert.equal(semanticApplyBlock(locals, source("failed")), "failed");
  assert.equal(semanticApplyBlock(locals, source("unsupported")), "failed");
  assert.equal(semanticApplyBlock(locals, source("ready")), "missing");
  assert.equal(semanticApplyBlock(locals, source("idle")), "missing");
  assert.equal(semanticApplyBlock(locals, ready), "missing");
  assert.equal(semanticApplyBlock([createLocalAdjustment("semantic", "s2", { data: snapshotSemanticData(readyResult.segmentation!) })], ready), null);
});
