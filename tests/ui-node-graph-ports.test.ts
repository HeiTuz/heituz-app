import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveParentServerNodeIds,
  getImageParentEdges,
  getIncomingImageEdges,
} from "../ui/src/lib/nodeGraph.ts";
import { mulberry32 } from "./_legacyGraphRule.ts";

type N = Parameters<typeof deriveParentServerNodeIds>[0][number];
type E = Parameters<typeof deriveParentServerNodeIds>[1][number];

/** deriveParentServerNodeIds exactly as it was before P3, on top of the unchanged getImageParentEdges. */
function legacyDerive(nodes: N[], edges: E[]): N[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const incomingOf = (id: string) => getImageParentEdges(nodes, edges).filter((edge) => edge.target === id);
  return nodes.map((node) => {
    const incoming = incomingOf(node.id);
    const parent = incoming[0] ? byId.get(incoming[0].source) : null;
    const nextParentServerNodeId = parent?.data.serverNodeId ?? null;
    const seen = new Set<string>(nextParentServerNodeId ? [nextParentServerNodeId] : []);
    const nextExtras: string[] = [];
    for (const edge of incoming.slice(1)) {
      const sid = byId.get(edge.source)?.data.serverNodeId;
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      nextExtras.push(sid);
    }
    const prevExtras = node.data.extraParentServerNodeIds ?? [];
    const same = node.data.parentServerNodeId === nextParentServerNodeId
      && prevExtras.length === nextExtras.length
      && prevExtras.every((id, i) => id === nextExtras[i]);
    if (same) return node;
    return { ...node, data: { ...node.data, parentServerNodeId: nextParentServerNodeId, extraParentServerNodeIds: nextExtras } };
  });
}

function randomUiGraph(seed: number): { nodes: N[]; edges: E[] } {
  const rand = mulberry32(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  const count = 2 + Math.floor(rand() * 7);
  const nodes = Array.from({ length: count }, (_, i): N => {
    const kind = pick(["imageNode", "imageNode", "imageNode", "textNode", "mpwNode", "elementReferenceNode"] as const);
    const data: Record<string, unknown> = { clientId: `n${i}`, parentServerNodeId: null, prompt: "" };
    if (kind === "imageNode" && rand() < 0.75) data.serverNodeId = `srv_${Math.floor(rand() * 5)}`;
    return { id: `n${i}`, type: kind, position: { x: 0, y: 0 }, data } as unknown as N;
  });
  const edges = Array.from({ length: Math.floor(rand() * 12) }, (_, i): E => {
    const toPrompt = rand() < 0.25;
    return {
      id: `e${i}`, source: pick(nodes).id, target: pick(nodes).id,
      sourceHandle: toPrompt ? "prompt-out" : "source-right",
      targetHandle: toPrompt ? "prompt-in" : pick(["target-top", "target-right", "target-bottom", "target-left"]),
    };
  });
  return { nodes, edges };
}

test("getIncomingImageEdges and deriveParentServerNodeIds match the pre-P3 order rule on 400 random graphs", () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const { nodes, edges } = randomUiGraph(seed);
    for (const node of nodes) {
      assert.deepEqual(
        getIncomingImageEdges(nodes, edges, node.id),
        getImageParentEdges(nodes, edges).filter((edge) => edge.target === node.id),
        `seed ${seed} incoming ${node.id}`,
      );
    }
    assert.deepEqual(deriveParentServerNodeIds(nodes, edges), legacyDerive(nodes, edges), `seed ${seed}`);
  }
});

test("deleting the edit-source edge promotes the next image edge, as before", () => {
  const image = (id: string, serverNodeId: string): N =>
    ({ id, type: "imageNode", position: { x: 0, y: 0 }, data: { clientId: id, serverNodeId, parentServerNodeId: null, prompt: "" } }) as unknown as N;
  const nodes = [image("a", "srv_a"), image("b", "srv_b"), image("t", "srv_t")];
  const edge = (id: string, source: string): E => ({ id, source, target: "t", sourceHandle: "source-right", targetHandle: "target-left" });
  const both = deriveParentServerNodeIds(nodes, [edge("e1", "a"), edge("e2", "b")]).find((n) => n.id === "t")!;
  assert.equal(both.data.parentServerNodeId, "srv_a");
  assert.deepEqual(both.data.extraParentServerNodeIds, ["srv_b"]);
  const afterDelete = deriveParentServerNodeIds(nodes, [edge("e2", "b")]).find((n) => n.id === "t")!;
  assert.equal(afterDelete.data.parentServerNodeId, "srv_b");
  assert.deepEqual(afterDelete.data.extraParentServerNodeIds, []);
});
