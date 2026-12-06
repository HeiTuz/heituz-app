import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readableViewport } from "../ui/src/components/node-canvas/readableViewport.ts";

const fit = { bounds: { x: 100, y: -120 }, floor: 1, clear: { left: 12, top: 160 } };

describe("first view of a graph", () => {
  it("raises a shrunken fit to the floor and starts at the graph's top-left, clear of the chrome", () => {
    assert.deepEqual(readableViewport({ x: 0, y: 0, zoom: 0.5 }, fit), { x: -88, y: 280, zoom: 1 });
  });

  it("moves only the axis that sits under the chrome", () => {
    assert.deepEqual(readableViewport({ x: 40, y: 0, zoom: 1 }, fit), { x: 40, y: 280, zoom: 1 });
  });

  it("leaves a readable, clear fit alone", () => {
    assert.equal(readableViewport({ x: 40, y: 300, zoom: 1 }, fit), null);
  });
});
