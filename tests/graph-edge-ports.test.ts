import test from "node:test";
import assert from "node:assert/strict";
import { assignInputPorts, resolveImageInputs } from "../shared/workflow/edgePorts.ts";
import { normalizeGraphPayload } from "../lib/graphPayload.ts";
import { legacyNormalize, randomGraph } from "./_legacyGraphRule.ts";

const image = (id: string, serverNodeId?: string) => ({ id, data: serverNodeId ? { serverNodeId } : {} });
const edge = (id: string, source: string, target: string, targetHandle = "target-left") =>
  ({ id, source, target, targetHandle });

test("the first image edge is the source, the rest are refs in order", () => {
  const nodes = [image("a"), image("b"), image("c"), image("t")];
  const ports = assignInputPorts(nodes, [edge("e1", "a", "t"), edge("e2", "b", "t"), edge("e3", "c", "t")]);
  assert.deepEqual(ports.get("e1"), { port: "source", index: 0 });
  assert.deepEqual(ports.get("e2"), { port: "refs", index: 0 });
  assert.deepEqual(ports.get("e3"), { port: "refs", index: 1 });
});

test("prompt edges and element references never take the source slot", () => {
  const nodes = [
    image("a"), image("t"),
    { id: "txt", data: { nodeType: "text-input" } },
    { id: "el", data: { nodeType: "element-reference" } },
  ];
  const ports = assignInputPorts(nodes, [
    edge("p", "txt", "t", "prompt-in"),
    edge("r", "el", "t"),
    edge("i", "a", "t"),
  ]);
  assert.deepEqual(ports.get("p"), { port: "prompt", index: 0 });
  assert.deepEqual(ports.get("r"), { port: "refs", index: 0 });
  assert.deepEqual(ports.get("i"), { port: "source", index: 0 });
});

test("a stored port is kept, and assignment is idempotent", () => {
  const nodes = [image("a"), image("b"), image("t")];
  const first = assignInputPorts(nodes, [edge("e1", "a", "t"), edge("e2", "b", "t")]);
  const stored = [
    { ...edge("e1", "a", "t"), toPort: first.get("e1")!.port, toIndex: first.get("e1")!.index },
    { ...edge("e2", "b", "t"), toPort: first.get("e2")!.port, toIndex: first.get("e2")!.index },
  ];
  assert.deepEqual([...assignInputPorts(nodes, stored)], [...first]);
  // Order no longer decides once ports are stored: reversing the array changes nothing.
  assert.deepEqual([...assignInputPorts(nodes, [...stored].reverse())].sort(), [...first].sort());
});

test("an edge without a port takes the next free index beside stored ones", () => {
  const nodes = [image("a"), image("b"), image("c"), image("t")];
  const ports = assignInputPorts(nodes, [
    { ...edge("e1", "a", "t"), toPort: "source", toIndex: 0 },
    { ...edge("e2", "b", "t"), toPort: "refs", toIndex: 0 },
    edge("e3", "c", "t"),
  ]);
  assert.deepEqual(ports.get("e3"), { port: "refs", index: 1 });
});

test("resolveImageInputs separates the source, orders refs by index and skips element edges", () => {
  const nodes = [image("a"), image("b"), image("c"), image("t"), { id: "el", data: { nodeType: "element-reference" } }];
  const inputs = resolveImageInputs(nodes, [
    edge("e1", "el", "t"), edge("e2", "a", "t"), edge("e3", "b", "t"), edge("e4", "c", "t"),
  ]);
  const resolved = inputs.get("t")!;
  assert.equal(resolved.sourceEdge?.id, "e2");
  assert.deepEqual(resolved.refEdges.map((e) => e.id), ["e3", "e4"]);
});

test("explicit-port parent links equal the order rule on 400 random graphs", () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const graph = randomGraph(seed);
    const expected = legacyNormalize(graph.nodes, graph.edges);
    const actual = normalizeGraphPayload(graph.nodes, graph.edges);
    for (const row of actual.nodes) {
      const data = JSON.parse(row.dataJson) as { parentServerNodeId: unknown; extraParentServerNodeIds: unknown };
      const legacy = expected.get(row.id)!;
      assert.equal(data.parentServerNodeId, legacy.parentServerNodeId, `seed ${seed} node ${row.id} parent`);
      assert.deepEqual(data.extraParentServerNodeIds, legacy.extraParentServerNodeIds, `seed ${seed} node ${row.id} extras`);
    }
  }
});

test("saving what was just stored changes no port, on 200 random graphs", () => {
  for (let seed = 1000; seed < 1200; seed += 1) {
    const graph = randomGraph(seed);
    const once = normalizeGraphPayload(graph.nodes, graph.edges);
    const stored = once.edges.map((row) => ({ id: row.id, source: row.source, target: row.target, data: JSON.parse(row.dataJson) as unknown }));
    const twice = normalizeGraphPayload(graph.nodes, stored);
    assert.deepEqual(twice.edges, once.edges, `seed ${seed}`);
    assert.deepEqual(twice.nodes, once.nodes, `seed ${seed}`);
  }
});

test("two stored `source` ports on one target: the second becomes a reference and no edge disappears", () => {
  const nodes = [image("a", "sa"), image("b", "sb"), image("c", "sc"), image("t")];
  const edges = [
    { ...edge("e1", "a", "t"), toPort: "source", toIndex: 0 },
    { ...edge("e2", "b", "t"), toPort: "source", toIndex: 0 },
    edge("e3", "c", "t"),
  ];
  const ports = assignInputPorts(nodes, edges);
  assert.deepEqual(ports.get("e1"), { port: "source", index: 0 });
  assert.deepEqual(ports.get("e2"), { port: "refs", index: 0 });
  assert.deepEqual(ports.get("e3"), { port: "refs", index: 1 });

  const resolved = resolveImageInputs(nodes, edges).get("t")!;
  assert.equal(resolved.sourceEdge?.id, "e1");
  assert.deepEqual(resolved.refEdges.map((e) => e.id), ["e2", "e3"], "every edge is still used");
});

test("a demoted source does not collide with a stored reference index", () => {
  const nodes = [image("a"), image("b"), image("c"), image("t")];
  const ports = assignInputPorts(nodes, [
    { ...edge("e1", "a", "t"), toPort: "source", toIndex: 0 },
    { ...edge("e2", "b", "t"), toPort: "source", toIndex: 0 },
    { ...edge("e3", "c", "t"), toPort: "refs", toIndex: 0 },
  ]);
  assert.deepEqual(ports.get("e3"), { port: "refs", index: 0 }, "a stored port stays put");
  assert.deepEqual(ports.get("e2"), { port: "refs", index: 1 });
});

test("resolveImageInputs keeps both edges even if the ports it is given name two sources", () => {
  const nodes = [image("a"), image("b"), image("t")];
  const edges = [edge("e1", "a", "t"), edge("e2", "b", "t")];
  const twoSources = new Map([["e1", { port: "source" as const, index: 0 }], ["e2", { port: "source" as const, index: 0 }]]);
  const resolved = resolveImageInputs(nodes, edges, twoSources).get("t")!;
  assert.equal(resolved.sourceEdge?.id, "e1");
  assert.deepEqual(resolved.refEdges.map((e) => e.id), ["e2"]);
});

test("a saved graph with two stored sources keeps all three edges, stores the demoted port, and a second save changes nothing", () => {
  const nodes = [
    { id: "a", data: { serverNodeId: "sa" } }, { id: "b", data: { serverNodeId: "sb" } },
    { id: "c", data: { serverNodeId: "sc" } }, { id: "t", data: {} },
  ];
  const edges = [
    { id: "e1", source: "a", target: "t", data: { toPort: "source", toIndex: 0 } },
    { id: "e2", source: "b", target: "t", data: { toPort: "source", toIndex: 0 } },
    { id: "e3", source: "c", target: "t", data: {} },
  ];
  const once = normalizeGraphPayload(nodes, edges);
  assert.equal(once.edges.length, 3);
  assert.equal(once.droppedEdges, 0);
  const stored = Object.fromEntries(once.edges.map((row) => {
    const data = JSON.parse(row.dataJson) as { toPort: string; toIndex: number };
    return [row.id, [data.toPort, data.toIndex]];
  }));
  assert.deepEqual(stored, { e1: ["source", 0], e2: ["refs", 0], e3: ["refs", 1] });
  const target = JSON.parse(once.nodes.find((n) => n.id === "t")!.dataJson) as { parentServerNodeId: string; extraParentServerNodeIds: string[] };
  assert.equal(target.parentServerNodeId, "sa");
  assert.deepEqual(target.extraParentServerNodeIds, ["sb", "sc"]);
  const twice = normalizeGraphPayload(nodes, once.edges.map((row) => ({ id: row.id, source: row.source, target: row.target, data: JSON.parse(row.dataJson) as unknown })));
  assert.deepEqual(twice.edges, once.edges);
});
