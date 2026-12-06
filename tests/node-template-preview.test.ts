import { describe, it } from "node:test";
import assert from "node:assert/strict";
// eslint-disable-next-line import/no-relative-packages
import { previewGraph } from "../routes/nodeTemplates.ts";
import type { NodeTemplateGraph } from "../lib/nodeTemplateStore.ts";

const graph = (nodes: NodeTemplateGraph["nodes"]): NodeTemplateGraph =>
  ({ nodes, edges: [], viewport: { x: 0, y: 0, zoom: 1 } }) as NodeTemplateGraph;

describe("previewGraph mini-graph normalization (0050)", () => {
  it("two nodes differing only horizontally (360, 0 vertical) both land at y=50 with symmetric x", () => {
    const preview = previewGraph(graph([
      { id: "a", position: { x: 0, y: 100 }, data: { kind: "prompt" } },
      { id: "b", position: { x: 360, y: 100 }, data: { kind: "result" } },
    ]));
    assert.equal(preview.length, 2);
    assert.equal(preview[0]!.y, 50);
    assert.equal(preview[1]!.y, 50);
    // symmetric around 50 at the range edges: 20 and 80
    assert.equal(preview[0]!.x, 20);
    assert.equal(preview[1]!.x, 80);
  });

  it("two nodes differing only vertically (0, 360) both land at x=50 with symmetric y", () => {
    const preview = previewGraph(graph([
      { id: "a", position: { x: 200, y: 0 }, data: { kind: "prompt" } },
      { id: "b", position: { x: 200, y: 360 }, data: { kind: "result" } },
    ]));
    assert.equal(preview[0]!.x, 50);
    assert.equal(preview[1]!.x, 50);
    assert.equal(preview[0]!.y, 20);
    assert.equal(preview[1]!.y, 80);
  });

  it("keeps both axes inside 20–80 even when one axis has no extent", () => {
    const flat = previewGraph(graph([
      { id: "a", position: { x: 0, y: 100 }, data: { kind: "prompt" } },
      { id: "b", position: { x: 360, y: 100 }, data: { kind: "result" } },
    ]));
    for (const point of flat) {
      assert.ok(point.x >= 20 && point.x <= 80, `x ${point.x} out of range`);
      assert.ok(point.y >= 20 && point.y <= 80, `y ${point.y} out of range`);
    }
  });

  it("a diagonal pair keeps its shape: the shorter axis is centred, not pinned to a corner", () => {
    const preview = previewGraph(graph([
      { id: "gpt", position: { x: 0, y: 0 }, data: { prompt: "" } },
      { id: "save", position: { x: 360, y: 180 }, data: { nodeType: "image-save" } },
    ]));
    assert.deepEqual(preview.map((point) => [point.x, point.y]), [[20, 35], [80, 65]]);
    assert.deepEqual(preview.map((point) => point.label), ["generator", "image-save"]);
  });

  it("all coordinates stay within 20–80 for a multi-node graph", () => {
    const preview = previewGraph(graph([
      { id: "a", position: { x: 0, y: 0 }, data: { kind: "prompt" } },
      { id: "b", position: { x: 300, y: 120 }, data: { kind: "generator" } },
      { id: "c", position: { x: 600, y: 240 }, data: { kind: "result" } },
    ]));
    for (const point of preview) {
      assert.ok(point.x >= 20 && point.x <= 80, `x ${point.x} out of range`);
      assert.ok(point.y >= 20 && point.y <= 80, `y ${point.y} out of range`);
    }
    // corners preserve relative geometry: leftmost maps to 20, rightmost to 80
    assert.equal(preview[0]!.x, 20);
    assert.equal(preview[2]!.x, 80);
  });

  it("a single node or a span of 0 lands at 50/50", () => {
    const single = previewGraph(graph([{ id: "a", position: { x: 123, y: 456 }, data: { kind: "generator" } }]));
    assert.deepEqual(single, [{ id: "a", x: 50, y: 50, label: "generator" }]);

    const stacked = previewGraph(graph([
      { id: "a", position: { x: 200, y: 0 }, data: { kind: "prompt" } },
      { id: "b", position: { x: 200, y: 0 }, data: { kind: "result" } },
    ]));
    assert.deepEqual(stacked.map((point) => [point.x, point.y]), [[50, 50], [50, 50]]);
  });

  it("an image generation node without kind or nodeType labels as 'generator'", () => {
    const preview = previewGraph(graph([
      { id: "gpt", position: { x: 0, y: 0 }, data: { prompt: "", provider: "gpt" } },
    ]));
    assert.equal(preview[0]!.label, "generator");
  });

  it("prefers kind, falls back to nodeType, and keeps the 16-node cap", () => {
    const kindFirst = previewGraph(graph([
      { id: "a", position: { x: 0, y: 0 }, data: { kind: "prompt", nodeType: "imageNode" } },
    ]));
    assert.equal(kindFirst[0]!.label, "prompt");

    const typeFallback = previewGraph(graph([
      { id: "el", position: { x: 0, y: 0 }, data: { nodeType: "element-reference" } },
    ]));
    assert.equal(typeFallback[0]!.label, "element-reference");

    const capped = previewGraph(graph(
      Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, position: { x: i * 10, y: 0 }, data: { kind: "prompt" } })),
    ));
    assert.equal(capped.length, 16);
  });
});
