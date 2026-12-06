import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderBoundingBox, renderHoverOutline, renderSelectionOutline } from "../ui/src/lib/canvas/annotationRenderer.ts";

/**
 * The selection chrome is the app's, not the annotation's: a 2px ink line with a 1px ring of the page colour inside it (plan v2 5.4 B8). It is
 * read from the tokens when drawn; here there is no page, so the system colours stand in. A canvas context is recorded, not drawn.
 */
interface Call { readonly op: string; readonly args: readonly unknown[]; readonly lineWidth: number; readonly strokeStyle: unknown; readonly dash: readonly number[]; readonly alpha: number }

function recorder() {
  const calls: Call[] = [];
  let dash: readonly number[] = [];
  const ctx = {
    lineWidth: 1, strokeStyle: "", globalAlpha: 1,
    save() {}, restore() {},
    setLineDash(next: number[]) { dash = next; },
    strokeRect(...args: number[]) { calls.push({ op: "strokeRect", args, lineWidth: this.lineWidth, strokeStyle: this.strokeStyle, dash, alpha: this.globalAlpha }); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const SIZE = { width: 200, height: 100 };
const BOX = { id: "b", x: 0.1, y: 0.2, width: 0.5, height: 0.4, color: "#ef4444", strokeWidth: 3 } as const;

test("a selected object gets a solid 2px ink line and a 1px ring of the page colour just inside it", () => {
  const { ctx, calls } = recorder();
  renderSelectionOutline(ctx, BOX, SIZE);
  assert.equal(calls.length, 2);
  assert.deepEqual([calls[0].lineWidth, calls[0].strokeStyle, calls[0].dash], [2, "CanvasText", []]);
  assert.deepEqual(calls[0].args, [20, 20, 100, 40]);
  assert.deepEqual([calls[1].lineWidth, calls[1].strokeStyle], [1, "Canvas"]);
  assert.deepEqual(calls[1].args, [22, 22, 96, 36], "the ring sits 2px inside the line");
});

test("a drag-to-select box is the same line, dashed; a box too small for a ring has none", () => {
  const { ctx, calls } = recorder();
  renderSelectionOutline(ctx, { start: { x: 0.5, y: 0.5 }, current: { x: 0.1, y: 0.3 } }, SIZE);
  assert.deepEqual(calls[0].dash, [5, 5]);
  const tiny = recorder();
  renderSelectionOutline(tiny.ctx, { ...BOX, width: 0.01, height: 0.01 }, SIZE);
  assert.equal(tiny.calls.length, 1);
});

test("the hover line is the ink at half strength, and the chrome carries no colour literal of its own", () => {
  const { ctx, calls } = recorder();
  renderHoverOutline(ctx, BOX, SIZE);
  assert.deepEqual([calls[0].strokeStyle, calls[0].alpha], ["CanvasText", 0.5]);
  const source = readFileSync("ui/src/lib/canvas/annotationRenderer.ts", "utf8");
  const chrome = source.slice(source.indexOf("function chromeColors"), source.indexOf("function drawArrowHead"));
  assert.doesNotMatch(chrome, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test("the box being drawn is the ink line, dashed, never a hue of its own", () => {
  const { ctx, calls } = recorder();
  renderBoundingBox(ctx, { start: { x: 0.5, y: 0.5 }, current: { x: 0.1, y: 0.3 } }, SIZE, "active");
  assert.equal(calls.length, 2, "a ring of the page colour, then the ink dashes");
  assert.equal(calls[0].strokeStyle, "Canvas");
  assert.deepEqual([calls[1].strokeStyle, calls[1].dash, calls[1].lineWidth], ["CanvasText", [8, 6], 2]);
  const source = readFileSync("ui/src/lib/canvas/annotationRenderer.ts", "utf8");
  const draw = source.slice(source.indexOf("export function renderBoundingBox"), source.indexOf("export function renderCanvasMemo"));
  assert.doesNotMatch(draw, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});
