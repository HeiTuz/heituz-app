import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCase, caseDefs, loadDetection, measureRecipe } from "../scripts/retouch-golden/extractWarp.mjs";
import { faceStages } from "../scripts/retouch-golden/faceRoute.mjs";
import { readManifest } from "../scripts/retouch-golden/warpManifest.mjs";

import type { DetectionResult } from "../ui/src/lib/retouch/detectTypes.ts";
import { HEAD_CONTOUR_POINTS, headContourMeshFor, headContourSource } from "../ui/src/lib/retouch/face/headContourMesh.ts";
import { buildPersonWeights } from "../ui/src/lib/retouch/face/weights.ts";

type GoldenCase = ReturnType<typeof buildCase>;
const allCases: GoldenCase[] = readManifest().cases;
const lane = allCases.filter(({ lane }) => lane === "f5");
const byId = new Map<string, GoldenCase>(lane.map((entry) => [entry.id, entry]));

function f5Case(id: string) {
  const entry = byId.get(`f5-${id}`);
  assert.ok(entry, id);
  return entry;
}

function sha(id: string): string {
  const { map } = f5Case(id);
  assert.ok(map, id);
  return map.sha256;
}

function actualMap(id: string, detection?: DetectionResult) {
  const entry = f5Case(id);
  const loaded = detection ?? loadDetection(entry.detection).result;
  const { warp } = measureRecipe(entry.recipe, loaded);
  assert.ok(warp, id);
  return warp;
}

function mapCell(map: ReturnType<typeof actualMap>, x: number, y: number): [number, number] {
  const at = (y * map.width + x) * 2;
  return [map.data[at], map.data[at + 1]];
}

test("F5 quick references and the full manifest agree", () => {
  const defs = caseDefs({ photos: false, quick: true, lanes: ["f5"] });
  assert.ok(defs.length >= 18);
  for (const { def, lane } of defs) assert.deepEqual(buildCase(def, lane), byId.get(def.id), def.id);
  assert.deepEqual(lane.map(({ id }) => id), caseDefs({ lanes: ["f5"] }).map(({ def }) => def.id));
});

test("F5 zoom, folds, protection and version gating", () => {
  const gain = f5Case("pose-p100").faceRelax[0];
  // The seventh rung, using the same repeated subtraction as the engine.
  let expected = 1;
  for (let i = 0; i < 7; i += 1) expected -= 0.05;
  assert.equal(gain, expected);
  assert.equal(new Set(["pose-p100", "pose-m100", "pose-p37_5", "plain-p100", "small-p100", "pose-size", "pose-legs"].map(sha)).size, 7);
  assert.equal(sha("crop-p100"), sha("pose-p100"));
  assert.equal(sha("crowd-both"), sha("crowd-both-swapped"));
  assert.notEqual(sha("crowd-both"), sha("crowd-selected-0"));
  assert.equal(sha("nomask-legs"), sha("legs-only"));
  assert.equal(sha("noface-legs"), sha("legs-only"));
  const mixed = f5Case("crowd-zoom-size-v2");
  assert.deepEqual(faceStages(mixed.recipe.face), new Set(["F4", "F5"]));
  assert.notEqual(sha("crowd-zoom-size-v2"), sha("crowd-selected-1"));
  for (const id of ["zoom-legacy", "zoom-v1"]) {
    const entry = f5Case(id);
    assert.equal(entry.expectError, undefined, id);
    assert.ok(entry.map, id);
  }
});

test("F5 head boxes round below, above, and at the half-row threshold", () => {
  const boundaries = [
    ["half-below", 128.4995, 128, 0.833005428314209],
    ["half-above", 128.50050000000002, 129, 0.8106150031089783],
    ["half-near-below", 128.49999999999997, 128, 0.8329894542694092],
    ["half-tie", 128.5, 129, 0.8106317520141602],
  ] as const;
  for (const [id, rawRows, rows, weight] of boundaries) {
    const entry = f5Case(id);
    const { result } = loadDetection(entry.detection);
    assert.ok(result?.segmentation, id);
    const mesh = headContourMeshFor(entry.recipe.face, result);
    assert.ok(mesh, id);
    const { centre, aspect, contour } = mesh;
    const outer = Math.max(...contour) * 1.7;
    const bounds = [(centre.x - outer) / aspect, (centre.x + outer) / aspect, centre.y - outer, centre.y + outer];
    assert.equal(128 * (bounds[3] - bounds[2]) / (bounds[1] - bounds[0]), rawRows, id);
    const grid = buildPersonWeights(result.segmentation, bounds);
    assert.deepEqual([grid.nx, grid.ny, grid.w[24 * grid.nx + 60]], [128, rows, weight], id);
  }
  assert.equal(new Set(boundaries.map(([id]) => sha(id))).size, boundaries.length);
});

test("F5 keeps the visible wrist fixed and does not protect visibility 0.5", () => {
  const protectedMap = actualMap("wrist-visibility");
  const bare = actualMap("pose-p100");
  assert.deepEqual(mapCell(protectedMap, 78, 225), [0.306640625, 0.4404296875]);
  assert.notDeepEqual(mapCell(protectedMap, 78, 225), mapCell(bare, 78, 225));
  assert.deepEqual(mapCell(protectedMap, 190, 220), mapCell(bare, 190, 220));
});

test("F5 still protects the wrist at the minimum face width", () => {
  const { result } = loadDetection(f5Case("width-at-min").detection);
  assert.ok(result?.faces?.[0] && result.poses?.[0]);
  const [face] = result.faces;
  assert.equal(face[454].x - face[234].x, 0.025);
  const bare: DetectionResult = {
    ...result,
    poses: [result.poses[0].map((point, index) => index === 15 ? { ...point, visibility: 0 } : point)],
  };
  assert.deepEqual(mapCell(actualMap("width-at-min"), 10, 212), [0.041015625, 0.4150390625]);
  assert.notDeepEqual(mapCell(actualMap("width-at-min", bare), 10, 212), [0.041015625, 0.4150390625]);
});

test("F5 maps a point on the moved ring to a float32 midpoint", () => {
  const ring = (value: number) => new Float64Array(HEAD_CONTOUR_POINTS).fill(value);
  const [x, y] = headContourSource({
    centre: { x: 0, y: 0.5 }, aspect: 1,
    core: ring(0.00224), contour: ring(0.029373138211667538), moved: ring(0.03125), keepouts: [],
  }, 0.03125, 0.5);
  assert.deepEqual([x, y], [0.029373138211667538, 0.5]);
  assert.equal(new Uint32Array(Float32Array.of(x).buffer)[0], 0x3cf09ff0);
});
