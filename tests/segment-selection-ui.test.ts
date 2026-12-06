import test from "node:test";
import assert from "node:assert/strict";
import {
  alphaGridFromRgba, alphaGridSize, isSolidAt, solidShare, type AlphaGrid,
} from "../ui/src/lib/segmentAlpha.ts";
import { selectionCoverage } from "../ui/src/lib/segmentCoverage.ts";
import { clearSegmentEditDraft, readSegmentEditDraft, saveSegmentEditDraft } from "../ui/src/lib/segmentEditDraft.ts";
import {
  groupByName, hitStack, isSelectable, listedSegments, partialEditLane, pressSelect, runProblem, selectionEditRequest, selectionErrorKey,
  selectionSourceOf, sentPrompt, shapeBox, shapeMaskStyle, summarizeSelection, toggleIndex, widenSelect, widenTarget, type PlacedSegmentItem, type ShapeEntry,
} from "../ui/src/lib/segmentSelection.ts";

const FRAME = { width: 100, height: 100 };

/** A grid of `width`x`height` cells where `solid(x, y)` says which cells are part of the shape. */
const gridOf = (width: number, height: number, solid: (x: number, y: number) => boolean): AlphaGrid => {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rgba[(y * width + x) * 4 + 3] = solid(x, y) ? 255 : 0;
  return alphaGridFromRgba(rgba, width, height);
};
const piece = (index: number, name: string, x: number, y: number, width: number, height: number, extra: Partial<PlacedSegmentItem> = {}): PlacedSegmentItem =>
  ({ index, name, file: `segments/h/${index}.png`, url: `/generated/segments/h/${index}.png`, width, height, place: { x, y }, areaRatio: (width * height) / 10_000, ...extra });
const full = (item: PlacedSegmentItem): ShapeEntry => ({ item, grid: gridOf(10, 10, () => true) });

test("alpha grid: size is capped at 512 on the longer side, solid cells are counted, points outside the box are never solid", () => {
  assert.deepEqual(alphaGridSize(100, 50), { width: 100, height: 50 });
  assert.deepEqual(alphaGridSize(2048, 1024), { width: 512, height: 256 });
  assert.deepEqual(alphaGridSize(1, 4000), { width: 1, height: 512 });
  const grid = gridOf(4, 4, (x, y) => x < 2 && y < 2);
  assert.equal(grid.solid, 4);
  assert.equal(solidShare(grid), 0.25);
  assert.equal(isSolidAt(grid, 0.1, 0.1), true);
  assert.equal(isSolidAt(grid, 0.9, 0.9), false);
  for (const [fx, fy] of [[-0.01, 0.1], [1, 0.1], [0.1, 1], [Number.NaN, 0.1]] as const) assert.equal(isSolidAt(grid, fx, fy), false);
  assert.equal(gridOf(2, 1, () => false).data[0], 0);
  const half = alphaGridFromRgba(new Uint8Array([0, 0, 0, 127, 0, 0, 0, 128]), 2, 1);
  assert.equal(half.solid, 1, "128 is the first solid alpha");
});

test("a press lands on the smallest piece that holds the point, by the shape's own area and not its box", () => {
  const woman = piece(1, "woman", 20, 20, 60, 60), nose = piece(2, "nose", 45, 45, 10, 10), ring = piece(3, "ring", 10, 10, 80, 80);
  const ringGrid = gridOf(10, 10, (x, y) => x === 0 || y === 0 || x === 9 || y === 9);
  const entries = [{ item: ring, grid: ringGrid }, full(woman), full(nose)];
  assert.deepEqual(hitStack({ u: 0.5, v: 0.5 }, FRAME, entries).map(item => item.index), [2, 1], "the nose first, then the woman; the ring's hole is not the ring");
  assert.deepEqual(hitStack({ u: 0.12, v: 0.5 }, FRAME, entries).map(item => item.index), [3], "on the ring's band only the ring holds it");
  assert.deepEqual(hitStack({ u: 0.01, v: 0.01 }, FRAME, entries), []);
  assert.deepEqual(hitStack({ u: 0.5, v: 0.5 }, FRAME, [...entries].reverse()).map(item => item.index), [2, 1], "the answer does not depend on the order of the list");
});

test("equal areas go to the lower index, and a piece without a place, a speck or one outside its box is never hit", () => {
  const a = piece(5, "a", 0, 0, 50, 50), b = piece(4, "b", 0, 0, 50, 50), unplaced = piece(6, "c", 0, 0, 50, 50, { place: null }), speck = piece(7, "d", 0, 0, 50, 50, { areaRatio: 0.001 });
  assert.deepEqual(hitStack({ u: 0.2, v: 0.2 }, FRAME, [a, b, unplaced, speck].map(full)).map(item => item.index), [4, 5]);
  assert.deepEqual(hitStack({ u: 0.7, v: 0.7 }, FRAME, [a, b].map(full)), []);
  assert.equal(isSelectable(unplaced), false);
  assert.equal(isSelectable(speck), false);
  assert.equal(isSelectable(a), true);
  assert.equal(isSelectable(piece(8, "e", 0, 0, 5, 5, { areaRatio: undefined })), true, "an unmeasured share does not make a piece a speck");
});

test("pressing toggles the smallest piece; widening swaps it for the next larger one under the same point; other presses start over", () => {
  assert.deepEqual(pressSelect([9], []), { selected: [9], trace: null }, "nothing under the point changes nothing");
  const first = pressSelect([], [2, 1, 5]);
  assert.deepEqual(first, { selected: [2], trace: { stack: [2, 1, 5], level: 0 } });
  assert.equal(widenTarget(first.trace), 1);
  const wider = widenSelect(first.selected, first.trace);
  assert.deepEqual(wider, { selected: [1], trace: { stack: [2, 1, 5], level: 1 } });
  const widest = widenSelect(wider.selected, wider.trace);
  assert.deepEqual(widest.selected, [5]);
  assert.equal(widenTarget(widest.trace), null);
  assert.deepEqual(widenSelect(widest.selected, widest.trace), widest, "nothing larger: nothing changes");
  assert.deepEqual(pressSelect([2, 9], [2, 1]), { selected: [9], trace: null }, "pressing the selected piece again takes it away");
  assert.deepEqual(widenSelect([9], null), { selected: [9], trace: null });
  // Widening onto a piece that is already selected does not list it twice.
  assert.deepEqual(widenSelect([2, 1], { stack: [2, 1], level: 0 }).selected, [1]);
  assert.deepEqual(toggleIndex([1, 2], 2), [1]);
  assert.deepEqual(toggleIndex([1], 3), [1, 3]);
});

test("pressing the spot again after widening takes the widened piece away, as the hint says; another spot starts from its own smallest piece", () => {
  const stack = [2, 1, 5], nose = pressSelect([], stack), face = widenSelect(nose.selected, nose.trace), woman = widenSelect(face.selected, face.trace);
  assert.deepEqual(pressSelect(face.selected, stack, face.trace), { selected: [], trace: null }, "the face goes, the nose is not added next to it");
  assert.deepEqual(pressSelect(woman.selected, stack, woman.trace), { selected: [], trace: null });
  assert.deepEqual(pressSelect([9, ...face.selected], stack, face.trace).selected, [9]);
  assert.deepEqual(pressSelect(face.selected, [7, 1], face.trace).selected, [1, 7], "a different spot is a different press");
  assert.deepEqual(pressSelect([], stack, face.trace), { selected: [2], trace: { stack, level: 0 } }, "a trace whose piece is no longer selected changes nothing");
});

test("summary: names once each in pick order, whole percent, never 0 while something is selected, outside is the rest", () => {
  const items = [piece(1, "woman", 0, 0, 50, 50, { areaRatio: 0.25 }), piece(2, "ears", 0, 0, 10, 10, { areaRatio: 0.004 }), piece(3, "ears", 0, 0, 10, 10, { areaRatio: 0.004 }),
    piece(4, "dot", 0, 0, 2, 2, { areaRatio: 0.002 })];
  assert.deepEqual(summarizeSelection(items, [], false), { items: [], names: [], percent: 0, underOne: false, empty: false });
  const both = summarizeSelection(items, [3, 1, 2], false);
  assert.deepEqual(both.names, ["ears", "woman"]);
  assert.equal(both.percent, 26);
  assert.equal(summarizeSelection(items, [1], true).percent, 75);
  const tiny = summarizeSelection(items, [4], false);
  assert.deepEqual([tiny.percent, tiny.underOne], [1, true]);
  assert.equal(summarizeSelection(items, [99], false).percent, 0, "an index that is not listed is ignored");
  const everything = [piece(1, "all", 0, 0, 100, 100, { areaRatio: 1 })];
  assert.equal(summarizeSelection(everything, [1], true).empty, false, "a share that is only listed never blocks: the server knows the real shapes");
  assert.equal(summarizeSelection(everything, [1], true, 1).empty, true, "measured coverage of the whole picture: the outside is nothing, and that cannot be sent");
  assert.equal(summarizeSelection(everything, [1], false, 1).empty, false, "the inside of everything is everything");
  assert.equal(summarizeSelection(items, [1], true).empty, false);
});

test("pieces that hold each other (a woman, her face and her hair) are not counted twice: the outside is what is left, and it can be edited", () => {
  const woman = piece(1, "woman", 0, 0, 100, 55, { areaRatio: 0.55 }), face = piece(2, "face", 20, 5, 25, 25, { areaRatio: 0.25 }), hair = piece(3, "hair", 10, 0, 40, 40, { areaRatio: 0.2 });
  const items = [woman, face, hair], all = [1, 2, 3];
  const listed = summarizeSelection(items, all, true);
  assert.deepEqual([listed.empty, listed.percent], [false, 45], "the sum of the shares is 1, which used to read as 'nothing left'");
  assert.equal(summarizeSelection(items, all, false).percent, 100, "a listed share only bounds the inside from above");
  const grids = new Map(items.map(item => [item.index, gridOf(10, 10, () => true)] as const));
  const covered = selectionCoverage(items, FRAME, grids);
  assert.ok(covered !== null && Math.abs(covered - 0.55) < 0.02, `covered ${covered}`);
  const measured = summarizeSelection(items, all, true, covered);
  assert.deepEqual([measured.empty, measured.percent], [false, 45]);
  assert.equal(summarizeSelection(items, all, false, covered).percent, 55);
  assert.equal(summarizeSelection(items, [1], true, 0.55).empty, false);
});

test("coverage: the union of the shapes on a grid over the frame; nothing chosen is 0; a shape that is not read, or has no place, makes it unknown", () => {
  const a = piece(1, "a", 0, 0, 50, 100), b = piece(2, "b", 25, 0, 50, 100), ring = piece(3, "ring", 0, 0, 100, 100, { place: null });
  const grids = new Map([[1, gridOf(10, 10, () => true)], [2, gridOf(10, 10, () => true)], [3, gridOf(10, 10, () => true)]]);
  assert.equal(selectionCoverage([], FRAME, grids), 0);
  assert.equal(selectionCoverage([a, b], FRAME, grids), 0.75, "two halves that overlap by a quarter");
  assert.equal(selectionCoverage([a, b], FRAME, new Map([[1, grids.get(1)!]])), null, "one of the shapes is not read yet");
  assert.equal(selectionCoverage([a, ring], FRAME, grids), null, "a cut-out whose position is not known");
  const holes = gridOf(10, 10, (x, y) => !(x >= 3 && x < 7 && y >= 3 && y < 7));
  assert.ok(Math.abs(selectionCoverage([a], FRAME, new Map([[1, holes]]))! - 0.5 * 0.84) < 0.02, "the shape's own transparent parts do not count");
  assert.equal(selectionCoverage([piece(4, "wide", 0, 0, 100, 50)], { width: 100, height: 50 }, new Map([[4, gridOf(10, 10, () => true)]])), 1, "a frame that is not square");
});

test("the draft of a picture: kept per file, an untouched dialog keeps none, and it goes when the edit is saved", () => {
  const empty = { selected: [], invert: false, edge: "normal" as const, instruction: "  " };
  saveSegmentEditDraft("a.png", { selected: [3, 1], invert: true, edge: "wide", instruction: "paint" });
  assert.deepEqual(readSegmentEditDraft("a.png"), { selected: [3, 1], invert: true, edge: "wide", instruction: "paint" });
  assert.equal(readSegmentEditDraft("b.png"), undefined);
  saveSegmentEditDraft("a.png", empty);
  assert.equal(readSegmentEditDraft("a.png"), undefined, "back to the start is no draft");
  saveSegmentEditDraft("a.png", { ...empty, instruction: "only words" });
  assert.equal(readSegmentEditDraft("a.png")?.instruction, "only words");
  clearSegmentEditDraft("a.png");
  assert.equal(readSegmentEditDraft("a.png"), undefined);
});

test("lane: the workspace's own lane when it can edit and its owner pays; otherwise the ChatGPT account; the mode follows the registry", () => {
  assert.deepEqual(partialEditLane("oauth"), { lane: "oauth", switched: false, mode: "mask", unavailable: false });
  assert.deepEqual(partialEditLane("grok"), { lane: "grok", switched: false, mode: "composite", unavailable: false });
  assert.deepEqual(partialEditLane("grok-api"), { lane: "grok-api", switched: false, mode: "composite", unavailable: false });
  for (const credit of ["fal", "kie", "nai", "comfy", "minimax", "atlascloud", "nonsense"]) {
    assert.deepEqual(partialEditLane(credit), { lane: "oauth", switched: true, mode: "mask", unavailable: false }, credit);
  }
});

test("lane: an account lane whose account is not connected gives way to a connected one, and the dialog knows when none is", () => {
  const out = { chatgpt: "not_connected", grok: "connected" };
  assert.deepEqual(partialEditLane("oauth", out), { lane: "grok", switched: true, mode: "composite", unavailable: false }, "ChatGPT is not connected, Grok is");
  assert.deepEqual(partialEditLane("fal", out), { lane: "grok", switched: true, mode: "composite", unavailable: false });
  assert.deepEqual(partialEditLane("grok", { chatgpt: "expired", grok: "connected" }), { lane: "grok", switched: false, mode: "composite", unavailable: false });
  assert.deepEqual(partialEditLane("api", { chatgpt: "not_connected", grok: "not_connected" }), { lane: "api", switched: false, mode: "mask", unavailable: false }, "an own key needs no account");
  assert.deepEqual(partialEditLane("oauth", { chatgpt: "not_connected", grok: "expired" }), { lane: "oauth", switched: false, mode: "mask", unavailable: true });
  assert.deepEqual(partialEditLane("fal", { chatgpt: "not_connected", grok: "not_connected" }), { lane: "oauth", switched: true, mode: "mask", unavailable: true });
  for (const unread of ["unknown", "unavailable", "connected", undefined]) {
    assert.equal(partialEditLane("oauth", { chatgpt: unread as string }).lane, "oauth", `an account that is ${unread} is not held against its lane`);
  }
});

test("the request carries the selection and the prompt, never an image, a mask or a size; the lane's settings ride only on its own lane", () => {
  const base = { requestId: "edit_1", source: "a/b.png", indexes: [3, 1, 3], names: ["nose", "woman"], invert: true, edge: "wide" as const, instruction: "  paint it  ", lane: "oauth" as const };
  const own = selectionEditRequest({ ...base, workspace: { provider: "oauth", model: "gpt-6-luna", quality: "high", moderation: "low", reasoningEffort: "low", imageToolModel: "x" } });
  assert.deepEqual(own, {
    requestId: "edit_1", provider: "oauth", n: 1, model: "gpt-6-luna", quality: "high", moderation: "low", reasoningEffort: "low",
    prompt: "paint it\n\nApply the change everywhere except the marked regions (nose, woman), which stay as they are.",
    selection: { source: "a/b.png", indexes: [1, 3], invert: true, edge: "wide" },
  }, "an image-tool model belongs to the API lane only");
  for (const key of ["image", "mask", "size", "references"]) assert.ok(!(key in own), key);
  const other = selectionEditRequest({ ...base, workspace: { provider: "fal", model: "some-fal-model", quality: "high" } });
  assert.deepEqual(Object.keys(other).sort(), ["n", "prompt", "provider", "requestId", "selection"]);
  const api = selectionEditRequest({ ...base, lane: "api", workspace: { provider: "api", imageToolModel: "gpt-image-2.5-flare" } });
  assert.equal(api.imageToolModel, "gpt-image-2.5-flare");
  assert.equal(sentPrompt("x", [], false), "x");
  assert.equal(selectionEditRequest({ ...base, names: [], invert: false, workspace: { provider: "x" } }).prompt, "paint it");
});

test("the run button needs a selection and an instruction", () => {
  assert.equal(runProblem({ selectedCount: 0, instruction: "x" }), "nothingSelected");
  assert.equal(runProblem({ selectedCount: 1, instruction: "  \n" }), "noInstruction");
  assert.equal(runProblem({ selectedCount: 1, instruction: "x" }), null);
});

test("the segments answer: only a finished one is read; frame and version are optional; names group in first-seen order; specks are not listed", () => {
  assert.equal(selectionSourceOf(undefined), null);
  assert.equal(selectionSourceOf({ state: "running", items: [] }), null);
  const old = selectionSourceOf({ state: "ready", items: [piece(1, "a", 0, 0, 5, 5)] });
  assert.deepEqual([old?.frame, old?.placementVersion], [null, undefined]);
  const placed = selectionSourceOf({ state: "ready", items: [], frame: { width: 640, height: 480 }, placementVersion: 1 } as never);
  assert.deepEqual([placed?.frame, placed?.placementVersion], [{ width: 640, height: 480 }, 1]);
  assert.equal(selectionSourceOf({ state: "ready", items: [], frame: { width: 0, height: 5 } } as never)?.frame, null);
  const items = [piece(1, "ears", 0, 0, 5, 5), piece(2, "nose", 0, 0, 5, 5), piece(3, "ears", 0, 0, 5, 5), piece(4, "dust", 0, 0, 1, 1, { areaRatio: 0.0005 })];
  assert.deepEqual(listedSegments(items).map(item => item.index), [1, 2, 3]);
  assert.deepEqual(groupByName(listedSegments(items)).map(group => [group.name, group.segments.map(item => item.index)]), [["ears", [1, 3]], ["nose", [2]]]);
});

test("a piece's box on the picture is in percent of the frame, and a piece without a place has none", () => {
  assert.deepEqual(shapeBox(piece(1, "a", 25, 50, 50, 10), { width: 100, height: 200 }), { left: 25, top: 25, width: 50, height: 5 });
  assert.equal(shapeBox(piece(2, "b", 0, 0, 1, 1, { place: null }), FRAME), null);
});

test("mask layers: each piece is placed by percent; the outside draws the whole picture minus the pieces", () => {
  const items = [piece(1, "a", 25, 0, 50, 100), piece(2, "b", 0, 40, 20, 20)];
  const inside = shapeMaskStyle(items, FRAME, false);
  assert.equal(inside.maskImage, 'url("/generated/segments/h/1.png"), url("/generated/segments/h/2.png")');
  assert.equal(inside.maskSize, "50% 100%, 20% 20%");
  assert.equal(inside.maskPosition, "50% 0%, 0% 50%", "a piece as wide as the picture sits at 0, otherwise left / (100 - width)");
  assert.equal(inside.maskComposite, "add, add");
  const outside = shapeMaskStyle(items, FRAME, true);
  assert.equal(outside.maskImage, 'linear-gradient(#000, #000), url("/generated/segments/h/1.png"), url("/generated/segments/h/2.png")');
  assert.equal(outside.maskComposite, "subtract, add, add");
  assert.equal(outside.maskSize, "100% 100%, 50% 100%, 20% 20%");
  assert.equal(shapeMaskStyle([piece(3, "c", 0, 0, 100, 100)], FRAME, false).maskPosition, "0% 0%");
  assert.equal(shapeMaskStyle([piece(4, "d", 0, 0, 5, 5, { url: '/x".png\\' })], FRAME, false).maskImage, 'url("/x.png")', "quotes and backslashes cannot leave the url()");
});

test("refusals of a partial edit get the dialog's own sentence; any other failure is left to the usual error handling", () => {
  for (const code of ["SELECTION_EMPTY", "SEGMENT_NOT_PLACED", "SELECTION_SOURCE_TOO_LARGE", "SELECTION_LANE_UNSUPPORTED", "SEGMENT_NOT_FOUND", "SELECTION_SOURCE_NOT_FOUND",
    "SELECTION_SOURCE_INVALID", "SELECTION_INVALID", "SELECTION_WITH_IMAGE", "SELECTION_COMPOSITE_FAILED"]) assert.notEqual(selectionErrorKey(code), null, code);
  assert.equal(selectionErrorKey("SELECTION_EMPTY"), "errEmpty");
  assert.equal(selectionErrorKey("ACCOUNT_LIMIT_REACHED"), null);
  assert.equal(selectionErrorKey(undefined), null);
  assert.equal(selectionErrorKey("toString"), null, "a name on the prototype is no code");
});
