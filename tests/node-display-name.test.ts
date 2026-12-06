import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nodeDisplayName, nodeKindOf } from "../ui/src/lib/nodeDisplayName.ts";
import { nodeWordsOf, workflowText } from "../ui/src/i18n/uiWorkflow.ts";
import type { GraphEdge, GraphNode, ImageNodeData } from "../ui/src/store/storeTypes.ts";
import type { ClientNodeId } from "../ui/src/lib/graph.ts";

/** What a node is called (plan v2 S7): "kind #place", plus the sentence it is made from. Never its id. */

function data(id: string, extra: Partial<ImageNodeData> = {}): ImageNodeData {
  return { clientId: id as ClientNodeId, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null, ...extra };
}
const image = (id: string, extra: Partial<ImageNodeData> = {}): GraphNode => ({ id, type: "imageNode", position: { x: 0, y: 0 }, data: data(id, extra) });
const text = (id: string, prompt: string): GraphNode => ({ id, type: "textNode", position: { x: 0, y: 0 }, data: data(id, { prompt, nodeType: "text-input" } as Partial<ImageNodeData>) });
const promptLink = (source: string, target: string): GraphEdge => ({ id: `${source}->${target}`, source, target, sourceHandle: "prompt-out", targetHandle: "prompt-in" } as GraphEdge);

const ko = nodeWordsOf("ko");

describe("nodeDisplayName", () => {
  it("names a node by its kind and its place among the nodes of that kind, in graph order", () => {
    const nodes = [image("nc_8f2a1b"), text("t1", ""), image("gen_77")];
    const graph = { nodes, edges: [] };
    assert.equal(nodeDisplayName(graph, "nc_8f2a1b", ko), "이미지 #1");
    assert.equal(nodeDisplayName(graph, "gen_77", ko), "이미지 #2");
    assert.equal(nodeDisplayName(graph, "t1", ko), "텍스트 #1");
  });

  it("is never the node's id, in any language", () => {
    const nodes = [image("nc_8f2a1b"), image("gen_77", { prompt: "a lighthouse" })];
    for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"] as const) {
      for (const node of nodes) {
        const name = nodeDisplayName({ nodes, edges: [] }, node.id, nodeWordsOf(locale));
        assert.ok(name.length > 0);
        assert.doesNotMatch(name, /nc_|gen_/);
      }
    }
  });

  it("takes the start of the text node upstream as the hint, and its own prompt when nothing feeds it", () => {
    const nodes = [text("t1", "등대 위로 지는 해,   천천히 다가가는 카메라 그리고 긴 문장이 이어진다"), image("a"), image("b", { prompt: "own words" })];
    const graph = { nodes, edges: [promptLink("t1", "a")] };
    assert.equal(nodeDisplayName(graph, "a", ko), "이미지 #1 · 등대 위로 지는 해, 천천히 다가가는 카메라…");
    assert.equal(nodeDisplayName(graph, "b", ko), "이미지 #2 · own words");
    assert.equal(nodeDisplayName(graph, "a", ko, { hint: false }), "이미지 #1");
  });

  it("reaches the text node through a prompt refining node", () => {
    const mpw: GraphNode = { id: "m1", type: "mpwNode", position: { x: 0, y: 0 }, data: data("m1", { nodeType: "mpw" } as Partial<ImageNodeData>) };
    const graph = { nodes: [text("t1", "red door"), mpw, image("a")], edges: [promptLink("t1", "m1"), promptLink("m1", "a")] };
    assert.equal(nodeDisplayName(graph, "a", ko), "이미지 #1 · red door");
    assert.equal(nodeDisplayName(graph, "m1", ko), "프롬프트 다듬기 #1 · red door");
  });

  it("does not loop on prompt links that form a cycle", () => {
    const graph = { nodes: [image("a"), image("b")], edges: [promptLink("a", "b"), promptLink("b", "a")] };
    assert.equal(nodeDisplayName(graph, "a", ko), "이미지 #1");
  });

  it("says nothing for a node the graph does not have", () => {
    assert.equal(nodeDisplayName({ nodes: [], edges: [] }, "ghost", ko), "");
  });

  it("tells a video node and a save node from an image node", () => {
    assert.equal(nodeKindOf({ id: "v", type: "falVideoNode", position: { x: 0, y: 0 }, data: data("v") }), "video");
    assert.equal(nodeKindOf({ id: "s", type: "imageSaveNode", position: { x: 0, y: 0 }, data: data("s") }), "imageSave");
    assert.equal(nodeKindOf(image("i")), "image");
  });

  it("has the same words in every language", () => {
    for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"] as const) {
      assert.match(workflowText(locale, "nodeName", { kind: "K", n: 3 }), /K #3/);
    }
  });
});
