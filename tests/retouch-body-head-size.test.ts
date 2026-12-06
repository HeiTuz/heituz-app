import assert from "node:assert/strict";
import { it } from "node:test";
import { applyBodyHeadSize } from "../ui/src/lib/retouch/bodyHeadSize.ts";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { withPortraitMaster } from "../ui/src/lib/retouch/portraitMaster.ts";
import { DEFAULT_RECIPE, isRecipeNeutral, normalizeBody } from "../ui/src/lib/retouch/recipe.ts";
import { composeWarp } from "../ui/src/lib/retouch/warpMap.ts";
import { DEFAULT_FACE } from "../ui/src/lib/retouch/faceWarp.ts";

const W = 800, H = 1200, MAP_W = 400, MAP_H = 600;
/** Face width 96 px; the eyes sit at y 0.3 and the chin 0.9 face widths below them. */
const FW = 96, EYE_X = 0.5, EYE_Y = 0.3;
const CHIN_Y = EYE_Y + 0.9 * FW / H;
const K = 0.1;

function detection(faces: Landmark[][] = [face()]): DetectionResult {
  return { imageId: "head-size", original: { width: W, height: H }, input: { width: W, height: H }, kinds: ["face"], faces, poses: null, segmentation: null };
}

function face(): Landmark[] {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: EYE_X, y: EYE_Y, z: 0 }));
  points[234] = { x: EYE_X - FW / 2 / W, y: EYE_Y, z: 0 };
  points[454] = { x: EYE_X + FW / 2 / W, y: EYE_Y, z: 0 };
  for (const index of [33, 133]) points[index] = { x: EYE_X - 0.04, y: EYE_Y, z: 0 };
  for (const index of [263, 362]) points[index] = { x: EYE_X + 0.04, y: EYE_Y, z: 0 };
  points[152] = { x: EYE_X, y: CHIN_Y, z: 0 };
  return points;
}

function warped(headSize: number, result: DetectionResult | null = detection(), selected = 0) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_W, MAP_H);
  const before = map.data.slice();
  applyBodyHeadSize(map, { ...DEFAULT_BODY, headSize }, result, selected);
  return { map, before };
}

/** Backward move (source minus output, in pixels) of the map cell under a normalized point. */
function moveAt(state: ReturnType<typeof warped>, x: number, y: number): { x: number; y: number } {
  const i = (Math.floor(y * MAP_H) * MAP_W + Math.floor(x * MAP_W)) * 2;
  return { x: (state.map.data[i] - state.before[i]) * W, y: (state.map.data[i + 1] - state.before[i + 1]) * H };
}

function twoFaces(): DetectionResult {
  const second = face().map((q) => ({ ...q, x: q.x - 0.3 }));
  return detection([face(), second]);
}

it("stays on the face it was given: selecting another face does not move it", () => {
  const body = { ...DEFAULT_BODY, headSize: 1, headSizeFace: 0 };
  const result = twoFaces();
  const first = composeWarp(body, { ...DEFAULT_FACE, selected: 0 }, result);
  const second = composeWarp(body, { ...DEFAULT_FACE, selected: 1 }, result);
  assert.notEqual(first, null);
  assert.deepEqual(second!.data, first!.data);
  const other = composeWarp({ ...body, headSizeFace: 1 }, DEFAULT_FACE, result);
  assert.notDeepEqual(other!.data, first!.data, "the owner decides");
  const missing = composeWarp({ ...body, headSizeFace: 5 }, DEFAULT_FACE, result);
  assert.deepEqual(missing!.data, bodyDisplacement(DEFAULT_BODY).data, "no such face draws nothing");
});

it("headSizeFace is kept only with a head size and only as a face index", () => {
  assert.equal(normalizeBody({ headSize: 0.5, headSizeFace: 1 }).headSizeFace, 1);
  for (const bad of [-1, 1.5, "1", null]) assert.equal(normalizeBody({ headSize: 0.5, headSizeFace: bad }).headSizeFace, undefined);
  assert.equal(normalizeBody({ headSize: 0, headSizeFace: 1 }).headSizeFace, undefined);
  assert.equal(normalizeBody({ headSizeFace: 1 }).headSizeFace, undefined);
  for (const headSize of [undefined, 0, -0, NaN, Infinity, "1"]) {
    const normalized = normalizeBody({ headSize, headSizeFace: 0 });
    assert.ok(!Object.hasOwn(normalized, "headSize"));
    assert.ok(!Object.hasOwn(normalized, "headSizeFace"));
  }
  for (const [input, expected] of [[-2, -1], [2, 1], [-0.25, -0.25]]) {
    const body = normalizeBody({ headSize: input, headSizeFace: 0 });
    assert.equal(body.headSize, expected);
    assert.equal(body.headSizeFace, 0);
  }
  assert.deepEqual(normalizeBody(DEFAULT_BODY), DEFAULT_BODY);
});

const around = (dxFaceWidths: number, dyFaceWidths: number) => [EYE_X + dxFaceWidths * FW / W, EYE_Y + dyFaceWidths * FW / H] as const;

it("a bigger head reads the source nearer the eye line: the crown and the sides move out in the picture", () => {
  const state = warped(1);
  const crown = moveAt(state, ...around(0, -1.5));
  assert.ok(crown.y > 0, "the crown reads from lower, so the hair top lands higher");
  assert.ok(Math.abs(crown.y - K * 1.5 * FW) < 0.5, `crown ${crown.y} against ${K * 1.5 * FW}`);
  assert.ok(moveAt(state, ...around(1, 0)).x < 0 && moveAt(state, ...around(-1, 0)).x > 0, "the sides read inward");
  assert.ok(moveAt(state, ...around(0, 0.5)).y < 0, "below the eyes the picture reads upward");
});

it("scales evenly in both directions, and a smaller head mirrors the bigger one", () => {
  const up = warped(1), down = warped(-1);
  const side = moveAt(up, ...around(1, 0)).x / FW, top = moveAt(up, ...around(0, -1)).y / FW;
  assert.ok(Math.abs(side + K) < 0.002 && Math.abs(top - K) < 0.002, `side ${side}, top ${top}`);
  assert.ok(Math.abs(moveAt(down, ...around(1, 0)).x + moveAt(up, ...around(1, 0)).x) < 1e-3, "mirrored");
  const half = warped(0.5);
  assert.ok(Math.abs(moveAt(half, ...around(0, -1)).y - top / 2 * FW) < 0.05, "linear in the value");
});

it("leaves the neck and the far background alone, and is the identity at 0, without a face, or for another face index", () => {
  const state = warped(1);
  const below = (CHIN_Y - EYE_Y) * H / FW;
  assert.equal(moveAt(state, ...around(0, below + 0.65)).y, 0, "past the chin fade");
  assert.equal(moveAt(state, ...around(2.5, below + 0.65)).x, 0, "shoulder level beside the neck");
  assert.equal(moveAt(state, ...around(0, -3.5)).y, 0, "past the outer radius");
  assert.ok(Math.abs(moveAt(state, ...around(0, below - 0.1)).y) > 0.5, "the chin itself still moves");
  for (const identity of [warped(0), warped(1, null), warped(1, detection([])), warped(1, detection(), 1)]) {
    assert.deepEqual(identity.map.data, identity.before);
  }
});

it("never folds the map, at either end", () => {
  for (const value of [1, -1]) {
    const { map } = warped(value);
    let lowest = Infinity;
    for (let y = 1; y < MAP_H - 1; y += 1) for (let x = 1; x < MAP_W - 1; x += 1) {
      const at = (dx: number, dy: number, c: number) => map.data[((y + dy) * MAP_W + x + dx) * 2 + c];
      const dxdx = (at(1, 0, 0) - at(-1, 0, 0)) * W / 2 / (W / MAP_W), dxdy = (at(0, 1, 0) - at(0, -1, 0)) * W / 2 / (H / MAP_H);
      const dydx = (at(1, 0, 1) - at(-1, 0, 1)) * H / 2 / (W / MAP_W), dydy = (at(0, 1, 1) - at(0, -1, 1)) * H / 2 / (H / MAP_H);
      lowest = Math.min(lowest, dxdx * dydy - dxdy * dydx);
    }
    assert.ok(lowest > 0.7, `Jacobian ${lowest} at ${value}`);
  }
});

it("the recipe keeps headSize: clamped, counted as a change, drawn by composeWarp, and scaled by the portrait master", () => {
  assert.equal(normalizeBody({ headSize: 3 }).headSize, 1);
  assert.equal(normalizeBody({ headSize: "x" }).headSize, undefined);
  assert.equal(normalizeBody({ headSize: -0.4 }).headSize, -0.4);
  assert.deepEqual(normalizeBody(DEFAULT_BODY), DEFAULT_BODY, "a recipe without a head size normalizes to the default");
  const sized = { ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, headSize: -0.3 } };
  assert.equal(isRecipeNeutral(sized), false);
  assert.equal(composeWarp(DEFAULT_BODY, DEFAULT_FACE, detection()), null);
  const map = composeWarp(sized.body, DEFAULT_FACE, detection());
  assert.notEqual(map, null);
  assert.ok(Math.abs(withPortraitMaster(sized, 50).body.headSize! + 0.15) < 1e-9);
});
