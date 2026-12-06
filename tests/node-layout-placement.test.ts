import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { GraphNode } from "../ui/src/store/storeDomainTypes.ts";
import { getNextRootPosition } from "../ui/src/lib/nodeLayout.ts";

const GAP = 40;
const DEF_W = 320;
const DEF_H = 480;

type AnyNode = Partial<GraphNode> & { id: string; position: { x: number; y: number } };

const node = (id: string, x: number, y: number, extra: Record<string, unknown> = {}): AnyNode =>
  ({ id, position: { x, y }, ...extra });

function boxesOverlap(a: AnyNode, b: { x: number; y: number }, w = DEF_W, h = DEF_H): boolean {
  const asize = { width: a.measured?.width ?? a.width ?? DEF_W, height: a.measured?.height ?? a.height ?? DEF_H };
  return a.position.x < b.x + w && b.x < a.position.x + asize.width
    && a.position.y < b.y + h && b.y < a.position.y + asize.height;
}

describe("getNextRootPosition placement", () => {
  it("empty graph returns initialPos(0,0)", () => {
    assert.deepEqual(getNextRootPosition([]), { x: 0, y: 0 });
  });

  it("clears below a measured tall node (height 560) instead of covering it", () => {
    const big = node("img", 0, 0, { measured: { width: 320, height: 560 } });
    const pos = getNextRootPosition([big as unknown as GraphNode]);
    assert.equal(pos.x, 0);
    assert.equal(pos.y, 560 + GAP);
    assert.equal(boxesOverlap(big as AnyNode, pos), false);
  });

  it("uses default size when a node is unmeasured", () => {
    const unmeasured = node("a", 0, 0);
    const pos = getNextRootPosition([unmeasured as unknown as GraphNode]);
    assert.equal(pos.y, DEF_H + GAP);
    assert.equal(boxesOverlap(unmeasured, pos), false);
  });

  it("ignores nodes that live only in the right-hand column", () => {
    const rightOnly = node("b", 400, 0, { measured: { width: 320, height: 900 } });
    const pos = getNextRootPosition([rightOnly as unknown as GraphNode]);
    assert.deepEqual(pos, { x: 0, y: 0 });
  });

  it("three consecutive additions never overlap any earlier node", () => {
    const nodes: AnyNode[] = [node("img0", 0, 0, { measured: { width: 320, height: 560 } })];
    for (let i = 0; i < 3; i += 1) {
      const pos = getNextRootPosition(nodes as unknown as GraphNode[]);
      for (const earlier of nodes) assert.equal(boxesOverlap(earlier, pos), false, `step ${i}`);
      nodes.push(node(`new${i}`, pos.x, pos.y));
    }
  });

  it("is deterministic for the same input", () => {
    const nodes = [
      node("a", 0, 0, { measured: { width: 320, height: 560 } }),
      node("b", 10, 700, { width: 300, height: 200 }),
    ] as unknown as GraphNode[];
    assert.deepEqual(getNextRootPosition(nodes), getNextRootPosition(nodes));
  });
});
