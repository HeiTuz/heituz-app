import { normalizeLocals, localActive } from "../ui/src/lib/retouch/localRecipe.ts";
import { makeDefaultGrade } from "../ui/src/lib/retouch/gradeRecipe.ts";
import { applyGradePixel } from "../ui/src/lib/retouch/grade3d.ts";
import { applyLevels, applyChannelTables } from "../ui/src/lib/retouch/lutBake.ts";
import { makeCurve } from "../ui/src/lib/retouch/monotoneSpline.ts";
import { DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";
import { preLutPixel } from "../ui/src/lib/retouch/colorMath.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalMask, normalizeLocalMask, rasterizeLocalMask, undoMaskStroke, type LocalMask } from "../ui/src/lib/retouch/localMask.ts";

const W = 40, H = 40;
const at = (m: Uint8Array, x: number, y: number) => m[y * W + x];
const brush = (over: Partial<LocalMask> = {}, stroke = {}): LocalMask => ({
  ...(createLocalMask("brush") as LocalMask),
  strokes: [{ points: [{ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.5 }], size: 0.2, hardness: 1, opacity: 1, ...stroke }],
  ...over,
} as LocalMask);

test("brush stamps continuously between points and leaves the rest empty", () => {
  const m = rasterizeLocalMask(brush(), W, H);
  assert.equal(at(m, 20, 20), 255); // midpoint of the segment, far from both endpoints
  assert.equal(at(m, 20, 2), 0);
  assert.equal(m.length, W * H);
});

test("opacity scales alpha and overlapping strokes composite as source-over", () => {
  const one = { points: [{ x: 0.5, y: 0.5 }], size: 0.5, hardness: 1, opacity: 0.5 };
  const single = rasterizeLocalMask({ ...createLocalMask("brush"), strokes: [one] } as LocalMask, W, H);
  assert.equal(at(single, 20, 20), 128);
  const double = rasterizeLocalMask({ ...createLocalMask("brush"), strokes: [one, one] } as LocalMask, W, H);
  assert.equal(at(double, 20, 20), 191); // 1 - 0.5 * 0.5 = 0.75
});

test("hardness 0 falls off from the centre, hardness 1 is flat", () => {
  const soft = rasterizeLocalMask(brush({}, { points: [{ x: 0.5, y: 0.5 }], size: 0.8, hardness: 0 }), W, H);
  assert.ok(at(soft, 20, 20) > at(soft, 28, 20) && at(soft, 28, 20) > at(soft, 34, 20));
  const hard = rasterizeLocalMask(brush({}, { points: [{ x: 0.5, y: 0.5 }], size: 0.8, hardness: 1 }), W, H);
  assert.equal(at(hard, 28, 20), 255);
});

test("feather 0 keeps a binary edge; continuous feather gives intermediate values that grow with the value", () => {
  const sharp = rasterizeLocalMask(brush(), W, H);
  assert.ok(sharp.every((v) => v === 0 || v === 255));
  const f30 = rasterizeLocalMask(brush({ feather: 30 }), W, H);
  const f80 = rasterizeLocalMask(brush({ feather: 80 }), W, H);
  const mid = (m: Uint8Array) => m.filter((v) => v > 0 && v < 255).length;
  assert.ok(mid(f30) > 0 && mid(f80) > mid(f30));
  assert.ok(at(f80, 20, 15) > 0 && at(f80, 20, 2) === 0);
});

test("undoMaskStroke removes only the last stroke, immutably", () => {
  const two = { ...createLocalMask("brush"), strokes: [
    { points: [{ x: 0.2, y: 0.2 }], size: 0.2, hardness: 1, opacity: 1 },
    { points: [{ x: 0.8, y: 0.8 }], size: 0.2, hardness: 1, opacity: 1 },
  ] } as LocalMask;
  const undone = undoMaskStroke(two);
  assert.equal(two.type === "brush" && two.strokes.length, 2);
  const m = rasterizeLocalMask(undone, W, H);
  assert.equal(at(m, 8, 8), 255);
  assert.equal(at(m, 32, 32), 0);
  assert.equal(undoMaskStroke(createLocalMask("linear")).type, "linear");
});

test("eraser subtracts existing coverage, respects opacity and survives saved recipes", () => {
  const painted = { points: [{ x: 0.5, y: 0.5 }], size: 0.4, hardness: 1, opacity: 1 };
  const eraser = { ...painted, opacity: 0.5, mode: "erase" as const };
  const once = rasterizeLocalMask({ ...createLocalMask("brush"), strokes: [painted, eraser] } as LocalMask, W, H);
  const twice = rasterizeLocalMask({ ...createLocalMask("brush"), strokes: [painted, eraser, eraser] } as LocalMask, W, H);
  assert.equal(at(once, 20, 20), 128);
  assert.equal(at(twice, 20, 20), 64);
  assert.equal(at(once, 20, 2), 0);
  const saved = normalizeLocalMask(JSON.parse(JSON.stringify({ ...createLocalMask("brush"), strokes: [eraser] })));
  assert.equal(saved?.type === "brush" && saved.strokes[0].mode, "erase");
  assert.deepEqual(rasterizeLocalMask(saved as LocalMask, W, H), rasterizeLocalMask({ ...createLocalMask("brush"), strokes: [eraser] } as LocalMask, W, H));
});

test("local selective color keeps its own channels and activates the local effect", () => {
  const selective = makeDefaultGrade().selective;
  selective.mode = "absolute";
  selective.channels.red = { c: 25, m: 0, y: -10, k: 5 };
  const [local] = normalizeLocals([{ id: "local-selective", mask: { type: "linear" }, selective }]);
  assert.deepEqual(local?.selective, selective);
  assert.equal(local?.strength, 100);
  assert.equal(localActive(local!), true);
  const input = [0.8, 0.2, 0.2] as [number, number, number];
  const expected = applyGradePixel(preLutPixel(input, { ...DEFAULT_RECIPE, color: local!.effects }), { ...DEFAULT_RECIPE.grade, selective: local!.selective! });
  assert.notDeepEqual(expected, input);
  assert.deepEqual(normalizeLocals([{ id: "legacy", mask: { type: "linear" }, effects: { exposure: 1 } }])[0]?.selective, undefined);
});

test("local HSL normalizes bands, applies color and survives saved recipes", () => {
  const hsl = makeDefaultGrade().hsl;
  hsl.red = { hue: 40, sat: 50, lum: 20 };
  const [local] = normalizeLocals([{ id: "local-hsl", mask: { type: "linear" }, hsl }]);
  assert.deepEqual(local?.hsl, hsl);
  assert.equal(localActive(local!), true);
  const input = [0.8, 0.2, 0.2] as [number, number, number];
  const expected = applyGradePixel(preLutPixel(input, { ...DEFAULT_RECIPE, color: local!.effects }), { ...DEFAULT_RECIPE.grade, hsl: local!.hsl! });
  assert.notDeepEqual(expected, input);
  const restored = normalizeLocals(JSON.parse(JSON.stringify([local])))[0];
  assert.deepEqual(restored?.hsl, hsl);
  const [clamped] = normalizeLocals([{ id: "clamped", mask: { type: "linear" }, hsl: { red: { hue: 400, sat: -200, lum: 300 } } }]);
  assert.deepEqual(clamped?.hsl.red, { hue: 100, sat: -100, lum: 100 });
  const [legacy] = normalizeLocals([{ id: "legacy-hsl", mask: { type: "linear" }, effects: { exposure: 1 } }]);
  assert.equal(legacy?.hsl, undefined);
});

test("local grading normalizes zones, applies color and survives saved recipes", () => {
  const grading = makeDefaultGrade().grading;
  grading.global = { hue: 120, sat: 50, luma: 20 };
  grading.balance = 20;
  grading.blending = 70;
  const [local] = normalizeLocals([{ id: "local-grading", mask: { type: "linear" }, grading }]);
  assert.deepEqual(local?.grading, grading);
  assert.equal(localActive(local!), true);
  const input = [0.8, 0.2, 0.2] as [number, number, number];
  const expected = applyGradePixel(preLutPixel(input, { ...DEFAULT_RECIPE, color: local!.effects }), { ...DEFAULT_RECIPE.grade, grading: local!.grading! });
  assert.notDeepEqual(expected, input);
  const restored = normalizeLocals(JSON.parse(JSON.stringify([local])))[0];
  assert.deepEqual(restored?.grading, grading);
  const [clamped] = normalizeLocals([{ id: "clamped-grading", mask: { type: "linear" }, grading: { global: { hue: 400, sat: -20, luma: 200 }, balance: -200, blending: 200 } }]);
  assert.deepEqual(clamped?.grading.global, { hue: 360, sat: 0, luma: 100 });
  assert.equal(clamped?.grading.balance, -100);
  assert.equal(clamped?.grading.blending, 100);
  const [legacy] = normalizeLocals([{ id: "legacy-grading", mask: { type: "linear" }, effects: { exposure: 1 } }]);
  assert.equal(legacy?.grading, undefined);
});

test("local levels normalize channels, activate and survive saved recipes", () => {
  const levels = { ...DEFAULT_RECIPE.levels, rgb: { inBlack: 0.1, gamma: 2, inWhite: 0.9, outBlack: 0.05, outWhite: 0.95 } };
  const [local] = normalizeLocals([{ id: "local-levels", mask: { type: "linear" }, levels }]);
  assert.deepEqual(local?.levels, levels);
  assert.equal(localActive(local!), true);
  assert.equal(applyLevels(local!.levels.rgb, 0.5), applyLevels(levels.rgb, 0.5));
  const restored = normalizeLocals(JSON.parse(JSON.stringify([local])))[0];
  assert.deepEqual(restored?.levels, levels);
  const [invalid] = normalizeLocals([{ id: "invalid-levels", mask: { type: "linear" }, levels: { rgb: { inBlack: 0.9, inWhite: 0.1 } } }]);
  assert.deepEqual(invalid?.levels.rgb, DEFAULT_RECIPE.levels.rgb);
  const [legacy] = normalizeLocals([{ id: "legacy-levels", mask: { type: "linear" }, effects: { exposure: 1 } }]);
  assert.equal(legacy?.levels, undefined);
});

test("local curves normalize channels, activate and survive saved recipes", () => {
  const curves = { ...DEFAULT_RECIPE.curves, rgb: [{ x: 0, y: 0 }, { x: 0.5, y: 0.7 }, { x: 1, y: 1 }] };
  const [local] = normalizeLocals([{ id: "local-curves", mask: { type: "linear" }, curves }]);
  assert.deepEqual(local?.curves, curves);
  assert.equal(localActive(local!), true);
  assert.ok(Math.abs(applyChannelTables({ ...DEFAULT_RECIPE, curves }, "r", 0.5) - makeCurve(curves.rgb)(0.5)) < 1e-9);
  const restored = normalizeLocals(JSON.parse(JSON.stringify([local])))[0];
  assert.deepEqual(restored?.curves, curves);
  const [invalid] = normalizeLocals([{ id: "invalid-curves", mask: { type: "linear" }, curves: { rgb: [{ x: 0.5, y: 0.5 }] } }]);
  assert.deepEqual(invalid?.curves.rgb, DEFAULT_RECIPE.curves.rgb);
  const [legacy] = normalizeLocals([{ id: "legacy-curves", mask: { type: "linear" }, effects: { exposure: 1 } }]);
  assert.equal(legacy?.curves, undefined);
});

test("linear: from=0, centre=0.5, to=1; feather 0 steps at the centre", () => {
  const lin = { ...createLocalMask("linear"), from: { x: 0, y: 0.5 }, to: { x: 1, y: 0.5 }, feather: 100 } as LocalMask;
  const m = rasterizeLocalMask(lin, W, H);
  assert.ok(at(m, 0, 5) <= 4 && at(m, W - 1, 5) >= 251);
  assert.ok(Math.abs(at(m, 19, 5) - 128) <= 6 && Math.abs(at(m, 20, 5) - 128) <= 6);
  const hard = rasterizeLocalMask({ ...lin, feather: 0 }, W, H);
  assert.equal(at(hard, 19, 5), 0);
  assert.equal(at(hard, 20, 5), 255);
});

test("radial: centre 1, outside 0, feather ramps toward the rim, invert last", () => {
  const rad = { ...createLocalMask("radial"), center: { x: 0.5, y: 0.5 }, radiusX: 0.4, radiusY: 0.4, feather: 100 } as LocalMask;
  const m = rasterizeLocalMask(rad, W, H);
  assert.ok(at(m, 20, 20) >= 240);
  assert.equal(at(m, 0, 0), 0);
  assert.ok(at(m, 20, 20) > at(m, 27, 20) && at(m, 27, 20) > at(m, 34, 20));
  const sharp = rasterizeLocalMask({ ...rad, feather: 0 }, W, H);
  assert.equal(at(sharp, 30, 20), 255);
  const inv = rasterizeLocalMask({ ...rad, invert: true }, W, H);
  assert.equal(inv[20 * W + 20], 255 - rasterizeLocalMask(rad, W, H)[20 * W + 20]);
  assert.equal(at(inv, 0, 0), 255);
});

test("normalizeLocalMask clamps, fills defaults and rejects unknown kinds", () => {
  assert.equal(normalizeLocalMask({ type: "wat" }), null);
  assert.equal(normalizeLocalMask(null), null);
  const r = normalizeLocalMask({ type: "radial", center: { x: 3, y: "x" }, radiusX: -1, feather: 500, invert: 1 });
  assert.deepEqual(r, { type: "radial", center: { x: 1, y: 0.5 }, radiusX: 0, radiusY: 0.25, feather: 100, invert: false });
  const b = normalizeLocalMask({ type: "brush", strokes: [{ points: [] }, { points: [{ x: 0.5, y: 0.5 }], opacity: 9 }, 5] });
  assert.equal(b?.type === "brush" && b.strokes.length, 1);
  assert.equal(b?.type === "brush" && b.strokes[0].opacity, 1);
});
