import assert from "node:assert/strict";
import { test } from "node:test";
import {
  alignTemplateNodeIds, applyNodeEdits, attachReference, describeTemplateGraph, editableNodes, EDITABLE_FIELDS,
  emptyReferenceNodes, MAX_EDIT_IMAGES, MAX_NODE_EDITS, parseNodeEdits, promptNodesFeeding, PUBLIC_NODE_KINDS,
  referenceFeedsTarget, resolveEditTarget, resolveNodeEdits, sessionGraphOfTemplate, withTargetPrompt, workflowTargets,
  type AttachedReference, type EditableNode, type ResolvedEdit, type SessionGraph, type TemplateGraph,
} from "../bin/lib/workflowGraph.ts";
import { composeStylingPrompt } from "../shared/workflow/styling.ts";

/** The MPW · Grok 8 · save workflow as the server instantiates it: react-flow types and the template's "input"/"output" handles. */
const TEMPLATE: TemplateGraph = {
  nodes: [
    { id: "n_text", type: "textNode", position: { x: 0, y: 0 }, data: { prompt: "a harbour", status: "idle" } },
    { id: "n_mpw", type: "mpwNode", position: { x: 200, y: 0 }, data: { mpwEnabled: true, mpwEngine: "codex", mpwModel: "gpt-6.1-sol" } },
    { id: "n_image", type: "imageNode", position: { x: 400, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 8, referenceImages: ["ref.png"], partialImageUrl: "x" } },
    { id: "n_save", type: "imageSaveNode", position: { x: 600, y: 0 }, data: { nodeType: "image-save" } },
  ],
  edges: [
    { id: "e_1", source: "n_text", target: "n_mpw", sourceHandle: "output", targetHandle: "input" },
    { id: "e_2", source: "n_mpw", target: "n_image", sourceHandle: "output", targetHandle: "input" },
    { id: "e_3", source: "n_image", target: "n_save", sourceHandle: "output", targetHandle: "input" },
  ],
};

test("a template becomes the session graph the studio saves: typed prompt nodes, reset state, studio handles in edge data", () => {
  const graph = sessionGraphOfTemplate(TEMPLATE);
  assert.deepEqual(graph.nodes.map((node) => [node.id, node.x, node.data.nodeType ?? null, node.data.status, node.data.clientId]), [
    ["n_text", 0, "text-input", "empty", "n_text"], ["n_mpw", 200, "mpw", "empty", "n_mpw"],
    ["n_image", 400, null, "empty", "n_image"], ["n_save", 600, "image-save", "empty", "n_save"],
  ]);
  const image = graph.nodes[2]!.data;
  assert.equal(image.provider, "grok");
  assert.equal(image.n, 8);
  assert.equal("referenceImages" in image, false);
  assert.equal("partialImageUrl" in image, false);
  assert.equal(graph.nodes[0]!.data.prompt, "a harbour");
  assert.deepEqual(graph.edges.map((edge) => [edge.id, edge.data.sourceHandle, edge.data.targetHandle]), [
    ["e_1", "prompt-out", "prompt-in"], ["e_2", "prompt-out", "prompt-in"], ["e_3", "source-right", "target-left"],
  ]);
  assert.deepEqual(workflowTargets(graph), ["n_image"]);
  assert.deepEqual(promptNodesFeeding(graph, ["n_image"]), ["n_text"]);
});

test("the targets are the image nodes no other image node takes from; two final images are two targets", () => {
  const chained: TemplateGraph = { nodes: [{ id: "a" }, { id: "b" }, { id: "s", data: { nodeType: "image-save" } }],
    edges: [{ id: "e1", source: "a", target: "b" }, { id: "e2", source: "b", target: "s" }] };
  assert.deepEqual(workflowTargets(chained), ["b"]);
  const forked: TemplateGraph = { nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [{ id: "e1", source: "a", target: "b" }, { id: "e2", source: "a", target: "c" }] };
  assert.deepEqual(workflowTargets(forked), ["b", "c"]);
  const wide: TemplateGraph = { nodes: Array.from({ length: 9 }, (_, i) => ({ id: `n${i}` })), edges: [] };
  assert.deepEqual(workflowTargets(wide), [], "more final images than a run takes");
  assert.deepEqual(workflowTargets({ nodes: [{ id: "t", type: "textNode" }], edges: [] }), []);
});

test("a listing describes the lanes, counts and MPW engine of a template", () => {
  assert.deepEqual(describeTemplateGraph(TEMPLATE), {
    nodes: 4, promptNodes: 1, saveNodes: 1, targets: ["n_image"],
    images: [{ nodeId: "n_image", provider: "grok", model: "grok-imagine-image", count: 8 }],
    mpw: [{ nodeId: "n_mpw", engine: "codex", model: "gpt-6.1-sol" }],
  });
});

const oldNode = (id: string, kind: string, prompt = "") => ({ id, type: "imageNode", data: { kind, prompt } });
const oldEdge = (id: string, source: string, target: string) => ({ id, source, target, sourceHandle: "output", targetHandle: "input" });
const promptOf = (graph: { nodes: Array<{ id: string; data: Record<string, unknown> }> }, id: string) => graph.nodes.find((node) => node.id === id)!.data.prompt;

test("the new prompt goes to the prompt node feeding the target, through MPW nodes", () => {
  const graph = sessionGraphOfTemplate(TEMPLATE);
  const replaced = withTargetPrompt(graph, ["n_image"], "a quiet harbour");
  assert.ok(replaced.ok);
  assert.deepEqual([replaced.nodeId, replaced.via], ["n_text", "prompt-node"]);
  assert.equal(promptOf(replaced.graph, "n_text"), "a quiet harbour");
  // The input graph is not changed.
  assert.equal(promptOf(graph, "n_text"), "a harbour");
});

test("an older template with no prompt node feeding the target takes the prompt on the target node itself", () => {
  const graph = sessionGraphOfTemplate({
    nodes: [oldNode("reference", "reference"), oldNode("edit", "edit", "edit prompt"), oldNode("video", "video")],
    edges: [oldEdge("e1", "reference", "edit"), oldEdge("e2", "edit", "video")],
  });
  assert.deepEqual(workflowTargets(graph), ["video"]);
  const replaced = withTargetPrompt(graph, ["video"], "a slow pan");
  assert.ok(replaced.ok);
  assert.deepEqual([replaced.nodeId, replaced.via], ["video", "target"]);
  assert.deepEqual(["reference", "edit", "video"].map((id) => promptOf(replaced.graph, id)), ["", "edit prompt", "a slow pan"]);
});

test("an older template's one prompt node feeding the single generator is the node that changes; a prompt node that feeds nothing is left alone", () => {
  const graph = sessionGraphOfTemplate({
    nodes: [oldNode("prompt", "prompt", "old"), oldNode("generator", "generator"), oldNode("other", "prompt", "unrelated")],
    edges: [oldEdge("e1", "prompt", "generator")],
  });
  assert.deepEqual(workflowTargets(graph), ["generator"]);
  const replaced = withTargetPrompt(graph, ["generator"], "new");
  assert.ok(replaced.ok);
  assert.deepEqual(["prompt", "other", "generator"].map((id) => promptOf(replaced.graph, id)), ["new", "unrelated", ""]);
});

test("several prompt nodes feeding the target are named, not chosen between", () => {
  const graph = sessionGraphOfTemplate({
    nodes: [oldNode("p1", "prompt"), oldNode("p2", "prompt"), oldNode("gen", "generator")],
    edges: [oldEdge("e1", "p1", "gen"), oldEdge("e2", "p2", "gen")],
  });
  const replaced = withTargetPrompt(graph, ["gen"], "x");
  assert.equal(replaced.ok, false);
  const refused = replaced as Extract<typeof replaced, { ok: false }>;
  assert.equal(refused.code, "WORKFLOW_PROMPT_UNCLEAR");
  assert.deepEqual(refused.candidates, ["p1", "p2"]);
  assert.equal(withTargetPrompt(graph, ["missing"], "x").ok, false);
});

// ---------------------------------------------------------------------------------------------------
// Node edits: the pure functions behind `heituz workflow plan --edits`. The unit under test is bin/lib/workflowGraph.ts.
// ---------------------------------------------------------------------------------------------------

/** The instance id a server instantiate gives a node: n_<uuid>. An arbitrary value the test may shape. */
const instanceId = (n: number) => `n_${`00000000-0000-4000-8000-`.slice(0, 24)}${String(n).padStart(12, "0")}`;

const ok = <T>(result: { ok: true } | { ok: false; code: string; message: string; candidates?: string[] }): T => {
  assert.equal(result.ok, true, `expected ok, got ${JSON.stringify(result)}`);
  return result as unknown as T;
};
const failure = (result: { ok: true } | { ok: false; code: string; message: string; candidates?: string[] }) => {
  assert.equal(result.ok, false, `expected a failure, got ${JSON.stringify(result)}`);
  return result as Extract<typeof result, { ok: false }>;
};

test("parseNodeEdits accepts a list of well-formed edits and keeps their order", () => {
  const parsed = ok<{ edits: Array<{ node: string; set: Record<string, unknown> }> }>(parseNodeEdits([
    { node: "template-node-1", set: { prompt: "a quiet harbour" } },
    { node: "template-node-2", set: { size: "grok:3:4:1k", n: 4 } },
    { node: "template-node-3", set: { images: ["a.png"] } },
  ]));
  assert.deepEqual(parsed.edits, [
    { node: "template-node-1", set: { prompt: "a quiet harbour" } },
    { node: "template-node-2", set: { size: "grok:3:4:1k", n: 4 } },
    { node: "template-node-3", set: { images: ["a.png"] } },
  ]);
  assert.deepEqual(ok<{ edits: unknown[] }>(parseNodeEdits([])).edits, []);
  // The limit is inclusive: 16 is the most one call may carry.
  const sixteen = Array.from({ length: MAX_NODE_EDITS }, (_unused, index) => ({ node: `n${index}`, set: { n: index + 1 } }));
  assert.equal(ok<{ edits: unknown[] }>(parseNodeEdits(sixteen)).edits.length, MAX_NODE_EDITS);
  // The input is not kept: the returned edits are fresh objects.
  const raw = [{ node: "n1", set: { prompt: "x" } }];
  const edits = ok<{ edits: Array<{ node: string; set: Record<string, unknown> }> }>(parseNodeEdits(raw)).edits;
  assert.notEqual(edits[0], raw[0]);
  assert.notEqual(edits[0]!.set, raw[0]!.set);
});

test("parseNodeEdits refuses what is not a list of at most sixteen edits", () => {
  for (const raw of [undefined, null, "prompt", 7, {}, { node: "n1" }, [1], [null], [["node"]]]) {
    assert.equal(failure(parseNodeEdits(raw)).code, "WORKFLOW_EDIT_INVALID", JSON.stringify(raw));
  }
  const seventeen = Array.from({ length: MAX_NODE_EDITS + 1 }, (_unused, index) => ({ node: `n${index}`, set: { n: 1 } }));
  assert.equal(failure(parseNodeEdits(seventeen)).code, "WORKFLOW_EDIT_INVALID");
});

test("parseNodeEdits refuses an unknown top-level key and names it", () => {
  const removed = failure(parseNodeEdits([{ node: "n1", set: { n: 1 }, unset: true }]));
  assert.equal(removed.code, "WORKFLOW_EDIT_INVALID");
  assert.match(removed.message, /unset/);
  assert.equal(failure(parseNodeEdits([{ node: "n1", set: { n: 1 }, value: 2 }])).code, "WORKFLOW_EDIT_INVALID");
});

test("parseNodeEdits refuses an empty node id and a node id past two hundred characters", () => {
  for (const node of ["", 7, null, undefined, {}, ["n1"]]) {
    assert.equal(failure(parseNodeEdits([{ node, set: { n: 1 } }])).code, "WORKFLOW_EDIT_INVALID", String(node));
  }
  const twoHundred = "n".repeat(200);
  assert.equal(ok<{ edits: unknown[] }>(parseNodeEdits([{ node: twoHundred, set: { n: 1 } }])).edits.length, 1);
  assert.equal(failure(parseNodeEdits([{ node: "n".repeat(201), set: { n: 1 } }])).code, "WORKFLOW_EDIT_INVALID");
});

test("parseNodeEdits refuses an empty set and a set that is not a plain object", () => {
  for (const set of [{}, null, "n=1", [], 3]) {
    assert.equal(failure(parseNodeEdits([{ node: "n1", set }])).code, "WORKFLOW_EDIT_INVALID", JSON.stringify(set));
  }
  assert.equal(failure(parseNodeEdits([{ node: "n1" }])).code, "WORKFLOW_EDIT_INVALID");
});

test("parseNodeEdits refuses a set key outside images/size/n/prompt and names it with the allowed list", () => {
  for (const key of ["provider", "model", "inputCount", "count", "Node", "size "]) {
    const refused = failure(parseNodeEdits([{ node: "n1", set: { [key]: "x" } }]));
    assert.equal(refused.code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED", key);
    assert.ok(refused.message.includes(key), refused.message);
    for (const allowed of ["images", "size", "n", "prompt"]) assert.ok(refused.message.includes(allowed), refused.message);
  }
  // One good key beside one bad one is still refused, and the good one alone passes.
  assert.equal(failure(parseNodeEdits([{ node: "n1", set: { n: 1, kind: "text" } }])).code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  assert.deepEqual(ok<{ edits: Array<{ set: Record<string, unknown> }> }>(parseNodeEdits([{ node: "n1", set: { n: 1 } }])).edits[0]!.set, { n: 1 });
});

test("parseNodeEdits takes one to six distinct non-empty image paths", () => {
  const six = ["a.png", "b.png", "c.png", "d.png", "e.png", "f.png"];
  const seven = [...six, "g.png"];
  assert.equal(MAX_EDIT_IMAGES, 6);
  assert.deepEqual(ok<{ edits: Array<{ set: { images: string[] } }> }>(parseNodeEdits([{ node: "n1", set: { images: six } }])).edits[0]!.set.images, six);
  assert.deepEqual(ok<{ edits: Array<{ set: { images: string[] } }> }>(parseNodeEdits([{ node: "n1", set: { images: ["a.png"] } }])).edits[0]!.set.images, ["a.png"]);
  for (const images of [[], seven, ["a.png", "a.png"], ["a.png", ""], [""], ["a.png", 2], "a.png", ["a.png", null]]) {
    assert.equal(failure(parseNodeEdits([{ node: "n1", set: { images } }])).code, "WORKFLOW_EDIT_INVALID", JSON.stringify(images));
  }
});

test("parseNodeEdits takes a size shaped like grok:3:4:1k, 1024x1536 or auto, and refuses spaces or forty-one characters", () => {
  for (const size of ["grok:3:4:1k", "1024x1536", "auto", "grok-2.image_3:4"]) {
    assert.equal(ok<{ edits: Array<{ set: { size: string } }> }>(parseNodeEdits([{ node: "n1", set: { size } }])).edits[0]!.set.size, size);
  }
  for (const size of ["grok 3:4", " 1024x1536", "1024x1536 ", "", "a".repeat(41), 1024, null, "grok:3:4/1k"]) {
    assert.equal(failure(parseNodeEdits([{ node: "n1", set: { size } }])).code, "WORKFLOW_EDIT_INVALID", JSON.stringify(size));
  }
  assert.equal(ok<{ edits: unknown[] }>(parseNodeEdits([{ node: "n1", set: { size: "a".repeat(40) } }])).edits.length, 1);
});

test("parseNodeEdits takes an integer n from 1 to 100", () => {
  assert.equal(ok<{ edits: Array<{ set: { n: number } }> }>(parseNodeEdits([{ node: "n1", set: { n: 8 } }])).edits[0]!.set.n, 8);
  for (const n of [0, -1, 1.5, 100.5, 101, "8", null, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(failure(parseNodeEdits([{ node: "n1", set: { n } }])).code, "WORKFLOW_EDIT_INVALID", String(n));
  }
  assert.equal(ok<{ edits: Array<{ set: { n: number } }> }>(parseNodeEdits([{ node: "n1", set: { n: 100 } }])).edits[0]!.set.n, 100);
  assert.equal(ok<{ edits: Array<{ set: { n: number } }> }>(parseNodeEdits([{ node: "n1", set: { n: 1 } }])).edits[0]!.set.n, 1);
});

test("parseNodeEdits takes a prompt with text and keeps its whitespace as written", () => {
  const prompt = "  a quiet harbour \n";
  assert.equal(ok<{ edits: Array<{ set: { prompt: string } }> }>(parseNodeEdits([{ node: "n1", set: { prompt } }])).edits[0]!.set.prompt, prompt);
  for (const bad of ["", "   ", "\n\t ", 7, null, ["a"]]) {
    assert.equal(failure(parseNodeEdits([{ node: "n1", set: { prompt: bad } }])).code, "WORKFLOW_EDIT_INVALID", JSON.stringify(bad));
  }
});

// The template as it is exported, and the same graph as instantiate returns it: same order, other ids.
const TEMPLATE_ID = (n: number) => `template-node-${n}`;
const templateNode = (n: number, node: Partial<TemplateGraph["nodes"][number]> = {}): TemplateGraph["nodes"][number] =>
  ({ id: TEMPLATE_ID(n), position: { x: n * 100, y: 0 }, ...node });
const edge = (id: string, source: string, target: string, targetHandle?: string | null): TemplateGraph["edges"][number] =>
  ({ id, source, target, sourceHandle: "output", ...(targetHandle === undefined ? {} : { targetHandle }) });

/** Text -> MPW -> Grok 8 (two reference lanes) -> save, with one image-load node feeding lane img1. */
const EXPORTED: TemplateGraph = {
  nodes: [
    templateNode(0, { type: "textNode", data: { prompt: "a harbour" } }),
    templateNode(1, { type: "mpwNode", data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "gpt-6.1-sol" } }),
    templateNode(2, { type: "imageNode", data: { provider: "grok", model: "grok-imagine-image", size: "grok:3:4:1k", n: 8, inputCount: 2 } }),
    templateNode(3, { data: { nodeType: "element-reference", elementName: "harbour.png" } }),
    templateNode(4, { type: "imageSaveNode", data: { nodeType: "image-save" } }),
  ],
  edges: [
    edge("e1", TEMPLATE_ID(0), TEMPLATE_ID(1), "input"),
    edge("e2", TEMPLATE_ID(1), TEMPLATE_ID(2), "input"),
    edge("e3", TEMPLATE_ID(3), TEMPLATE_ID(2), "img1"),
    edge("e4", TEMPLATE_ID(2), TEMPLATE_ID(4), "input"),
  ],
};

// The instantiate ids, one per exported node in the export's own order.
const INSTANCE_IDS = EXPORTED.nodes.map((_unused, index) => instanceId(index));
const INSTANCE_OF = new Map(EXPORTED.nodes.map((node, index) => [node.id, INSTANCE_IDS[index]!]));

/** The same graph after instantiate: the ids are the session graph's, the order and kinds are the export's. */
const INSTANTIATED: TemplateGraph = {
  nodes: EXPORTED.nodes.map((node, index) => ({ ...node, id: INSTANCE_IDS[index]! })),
  edges: EXPORTED.edges.map((item, index) => ({
    ...item, id: `se${index + 1}`,
    source: INSTANCE_OF.get(item.source)!, target: INSTANCE_OF.get(item.target)!,
  })),
};

test("alignTemplateNodeIds pairs the export's node ids with the instantiated graph's, index by index", () => {
  const aligned = ok<{ byTemplateId: Map<string, string> }>(alignTemplateNodeIds(EXPORTED, INSTANTIATED));
  assert.deepEqual([...aligned.byTemplateId.entries()], [
    [TEMPLATE_ID(0), SESSION_IDS[0]], [TEMPLATE_ID(1), SESSION_IDS[1]], [TEMPLATE_ID(2), SESSION_IDS[2]],
    [TEMPLATE_ID(3), SESSION_IDS[3]], [TEMPLATE_ID(4), SESSION_IDS[4]],
  ]);
  assert.equal(aligned.byTemplateId.get(TEMPLATE_ID(2)), INSTANCE_IDS[2]);
  assert.equal(aligned.byTemplateId.size, EXPORTED.nodes.length);
});

test("alignTemplateNodeIds refuses a node count, a kind at an index, or a repeated exported id that does not line up", () => {
  const short: TemplateGraph = { nodes: INSTANTIATED.nodes.slice(0, 4), edges: INSTANTIATED.edges };
  assert.equal(failure(alignTemplateNodeIds(EXPORTED, short)).code, "WORKFLOW_TEMPLATE_SHAPE_MISMATCH");
  const long: TemplateGraph = { nodes: [...INSTANTIATED.nodes, { id: instanceId(9), position: { x: 0, y: 0 }, data: {} }], edges: INSTANTIATED.edges };
  assert.equal(failure(alignTemplateNodeIds(EXPORTED, long)).code, "WORKFLOW_TEMPLATE_SHAPE_MISMATCH");
  const elsewhere: TemplateGraph = { nodes: INSTANTIATED.nodes.map((node, index) => index === 2 ? { ...node, type: "mpwNode", data: { nodeType: "mpw" } } : node), edges: INSTANTIATED.edges };
  assert.equal(failure(alignTemplateNodeIds(EXPORTED, elsewhere)).code, "WORKFLOW_TEMPLATE_SHAPE_MISMATCH");
  const repeated: TemplateGraph = { nodes: EXPORTED.nodes.map((node, index) => index === 3 ? { ...node, id: TEMPLATE_ID(2) } : node), edges: EXPORTED.edges };
  assert.equal(failure(alignTemplateNodeIds(repeated, INSTANTIATED)).code, "WORKFLOW_TEMPLATE_SHAPE_MISMATCH");
});

/** The instantiated graph opened as a session: the node ids are the very ids editableNodes is asked about. */
const SESSION: SessionGraph = sessionGraphOfTemplate(INSTANTIATED);
const SESSION_IDS = INSTANCE_IDS;
const ID_OF_TEMPLATE = INSTANCE_OF;
const LISTED = (): EditableNode[] => editableNodes(INSTANTIATED, ID_OF_TEMPLATE as ReadonlyMap<string, string>);

test("editableNodes lists every node with the id to name it by, the fields it takes, and what it holds now", () => {
  const listed = editableNodes(INSTANTIATED, ok<{ byTemplateId: Map<string, string> }>(alignTemplateNodeIds(EXPORTED, INSTANTIATED)).byTemplateId);
  assert.deepEqual(listed.map((entry) => entry.node), EXPORTED.nodes.map((node) => node.id));
  assert.deepEqual(listed, [
    { node: TEMPLATE_ID(0), nodeId: SESSION_IDS[0], kind: "text", editable: ["prompt"], current: { prompt: "a harbour" } },
    { node: TEMPLATE_ID(1), nodeId: SESSION_IDS[1], kind: "mpw", editable: [], current: { engine: "codex", model: "gpt-6.1-sol" } },
    // The loader reaches the generator through its img1 lane, so that lane is listed first.
    { node: TEMPLATE_ID(2), nodeId: SESSION_IDS[2], kind: "generator", editable: ["size", "n", "quality"], current: {
      provider: "grok", model: "grok-imagine-image", size: "grok:3:4:1k", n: 8, quality: null, qualities: ["low", "medium", "high"], inputCount: 2,
      inputs: [{ handle: "img1", from: TEMPLATE_ID(3), fromKind: "reference" }] } },
    { node: TEMPLATE_ID(3), nodeId: SESSION_IDS[3], kind: "reference", editable: ["images"], current: { hasImage: false, imageCount: 0, elementName: "harbour.png" } },
    { node: TEMPLATE_ID(4), nodeId: SESSION_IDS[4], kind: "save", editable: [], current: {} },
  ]);
});

test("a generator lists the reference lanes that feed it in img1, img2 order and says how many lanes it offers", () => {
  const graph: TemplateGraph = {
    nodes: [
      { id: "target", type: "imageNode", data: { provider: "grok", inputCount: 3 } },
      { id: "gen2", type: "imageNode", data: { provider: "grok" } },
      { id: "loader", data: { nodeType: "element-reference" } },
      { id: "text", type: "textNode", data: { prompt: "x" } },
      { id: "mpw", type: "mpwNode", data: { nodeType: "mpw" } },
      { id: "save", type: "imageSaveNode", data: { nodeType: "image-save" } },
    ],
    edges: [
      // A text or MPW node is not an input lane: only the loaders and the other generators are.
      edge("a", "text", "target", "img1"),
      edge("b", "gen2", "target", "img2"),
      edge("c", "loader", "target", null),
      edge("d", "gen2", "target", "img2"),
      edge("e", "loader", "target", "img1"),
      edge("f", "loader", "target", "img10"),
      edge("g", "mpw", "target", "img3"),
    ],
  };
  const [generator] = editableNodes(graph, new Map()).filter((entry) => entry.kind === "generator");
  assert.deepEqual(generator!.current.inputs, [
    { handle: "img1", from: "loader", fromKind: "reference" },
    { handle: "img2", from: "gen2", fromKind: "generator" },
    { handle: "img2", from: "gen2", fromKind: "generator" },
    { handle: "img10", from: "loader", fromKind: "reference" },
    { handle: "", from: "loader", fromKind: "reference" },
  ]);
  assert.equal(generator!.current.inputCount, 3);
  // A node the id map does not know is named by the instance id it was given.
  const unaligned = editableNodes(INSTANTIATED, new Map());
  assert.deepEqual([unaligned[0]!.node, unaligned[0]!.kind, unaligned[0]!.editable], [SESSION_IDS[0], "text", ["prompt"]]);
});

test("a reference node says whether a picture hangs on it, how many files it holds, and the element's name", () => {
  const [empty, loaded, broken] = editableNodes({ nodes: [
    { id: SESSION_IDS[4], data: { nodeType: "element-reference", elementName: "harbour.png" } },
    { id: SESSION_IDS[3], data: { nodeType: "element-reference", elementId: "el-1", elementName: "two.png", refCount: 3 } },
    { id: SESSION_IDS[2], data: { nodeType: "element-reference", elementId: "el-2", elementName: "", missing: true, refCount: -1 } },
  ], edges: [] }, new Map()).filter((entry) => entry.kind === "reference");
  assert.deepEqual(empty!.current, { hasImage: false, imageCount: 0, elementName: "harbour.png" });
  assert.deepEqual(loaded!.current, { hasImage: true, imageCount: 3, elementName: "two.png" });
  assert.deepEqual(broken!.current, { hasImage: false, imageCount: 0, elementName: null });
});

test("the fields a node kind takes are the contract's table, and the kinds are all twelve", () => {
  assert.deepEqual(PUBLIC_NODE_KINDS, ["reference", "generator", "text", "mpw", "save", "textSave", "video", "falVideo", "layers", "segment", "pick", "styling"]);
  assert.deepEqual(EDITABLE_FIELDS, { reference: ["images"], generator: ["size", "n", "quality"], text: ["prompt"], mpw: [], save: [], textSave: [],
    video: ["prompt", "duration", "resolution", "aspectRatio", "imageRole"], falVideo: [], layers: [], segment: [], pick: [], styling: ["slots", "styling"] });
});

// ---------------------------------------------------------------------------------------------------
// The resolution and application of edits.
// ---------------------------------------------------------------------------------------------------

const saveNode = (id: string): EditableNode => ({ node: id, nodeId: `n_${id}`, kind: "save", editable: [], current: {} });

test("resolveEditTarget takes a node id, a kind with one node, and a generator by kind", () => {
  const nodes = LISTED();
  const byId = ok<{ target: EditableNode }>(resolveEditTarget(nodes, TEMPLATE_ID(2)));
  assert.equal(byId.target.nodeId, SESSION_IDS[2]);
  const reference = ok<{ target: EditableNode }>(resolveEditTarget(nodes, "kind:reference"));
  assert.deepEqual([reference.target.node, reference.target.kind], [TEMPLATE_ID(3), "reference"]);
  const generator = ok<{ target: EditableNode }>(resolveEditTarget(nodes, "kind:generator"));
  assert.deepEqual([generator.target.node, generator.target.kind], [TEMPLATE_ID(2), "generator"]);
  const text = ok<{ target: EditableNode }>(resolveEditTarget(nodes, "kind:text"));
  assert.deepEqual([text.target.node, text.target.kind], [TEMPLATE_ID(0), "text"]);
  const save = ok<{ target: EditableNode }>(resolveEditTarget(nodes, "kind:save"));
  assert.deepEqual([save.target.node, save.target.kind], [TEMPLATE_ID(4), "save"]);
});

test("two nodes of one kind are named as candidates rather than chosen between", () => {
  const both = failure(resolveEditTarget([saveNode("a"), saveNode("b")], "kind:save"));
  assert.equal(both.code, "WORKFLOW_EDIT_AMBIGUOUS");
  assert.deepEqual(both.candidates, ["a", "b"]);
});

test("a selector the workflow has no node for names the candidates it does have", () => {
  const nodes = LISTED();
  const noReference = failure(resolveEditTarget([{ node: "a", nodeId: "n_a", kind: "generator", editable: ["size", "n"], current: {} }], "kind:reference"));
  assert.equal(noReference.code, "WORKFLOW_EDIT_NODE_NOT_FOUND");
  assert.match(noReference.message, /no image-load node/);
  const noText = failure(resolveEditTarget([{ node: "a", nodeId: "n_a", kind: "generator", editable: ["size", "n"], current: {} }], "kind:text"));
  assert.equal(noText.code, "WORKFLOW_EDIT_NODE_NOT_FOUND");
  assert.match(noText.message, /no text node in this workflow/);
  const unknown = failure(resolveEditTarget(nodes, "template-node-99"));
  assert.equal(unknown.code, "WORKFLOW_EDIT_NODE_NOT_FOUND");
  assert.deepEqual(unknown.candidates, EXPORTED.nodes.map((node) => node.id));
  const malformed = failure(resolveEditTarget(nodes, "kind:nope"));
  assert.equal(malformed.code, "WORKFLOW_EDIT_INVALID");
  for (const kind of PUBLIC_NODE_KINDS) assert.ok(malformed.message.includes(kind), malformed.message);
});

test("resolveNodeEdits keeps the order of the edits and names each one's node, nodeId and kind", () => {
  const nodes = LISTED();
  const resolved = ok<{ resolved: ResolvedEdit[] }>(resolveNodeEdits(nodes, [
    { node: TEMPLATE_ID(0), set: { prompt: "a quiet harbour" } },
    { node: "kind:generator", set: { size: "1024x1536", n: 2 } },
    { node: TEMPLATE_ID(3), set: { images: ["a.png", "b.png"] } },
  ]));
  assert.deepEqual(resolved.resolved, [
    { selector: TEMPLATE_ID(0), node: TEMPLATE_ID(0), nodeId: SESSION_IDS[0], kind: "text", set: { prompt: "a quiet harbour" } },
    { selector: "kind:generator", node: TEMPLATE_ID(2), nodeId: SESSION_IDS[2], kind: "generator", set: { size: "1024x1536", n: 2 } },
    { selector: TEMPLATE_ID(3), node: TEMPLATE_ID(3), nodeId: SESSION_IDS[3], kind: "reference", set: { images: ["a.png", "b.png"] } },
  ]);
});

test("resolveNodeEdits refuses a field the node's kind does not take, naming the node and the fields it does take", () => {
  const nodes = LISTED();
  const textSize = failure(resolveNodeEdits(nodes, [{ node: TEMPLATE_ID(0), set: { size: "1024x1536" } }]));
  assert.equal(textSize.code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  assert.ok(textSize.message.includes("size") && textSize.message.includes("prompt"), textSize.message);
  const mpwPrompt = failure(resolveNodeEdits(nodes, [{ node: "kind:mpw", set: { prompt: "x" } }]));
  assert.equal(mpwPrompt.code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  assert.match(mpwPrompt.message, /read-only|no editable fields/);
  const referenceSize = failure(resolveNodeEdits(nodes, [{ node: TEMPLATE_ID(3), set: { size: "1024x1536" } }]));
  assert.equal(referenceSize.code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  // A failure of the selector itself comes back as it is.
  assert.equal(failure(resolveNodeEdits(nodes, [{ node: "kind:nope", set: { n: 1 } }])).code, "WORKFLOW_EDIT_INVALID");
  assert.equal(failure(resolveNodeEdits(nodes, [{ node: TEMPLATE_ID(9), set: { n: 1 } }])).code, "WORKFLOW_EDIT_NODE_NOT_FOUND");
});

test("two edits that reach the same node are a conflict, by field or by selector", () => {
  const nodes = LISTED();
  const sameField = failure(resolveNodeEdits(nodes, [{ node: TEMPLATE_ID(0), set: { prompt: "a" } }, { node: TEMPLATE_ID(0), set: { prompt: "b" } }]));
  assert.equal(sameField.code, "WORKFLOW_EDIT_CONFLICT");
  assert.deepEqual(sameField.candidates, [TEMPLATE_ID(0)]);
  const otherField = failure(resolveNodeEdits(nodes, [{ node: TEMPLATE_ID(2), set: { size: "1024x1536" } }, { node: TEMPLATE_ID(2), set: { n: 2 } }]));
  assert.equal(otherField.code, "WORKFLOW_EDIT_CONFLICT");
  assert.deepEqual(otherField.candidates, [TEMPLATE_ID(2)]);
  // One node named by id and again by kind is the same node.
  const byBoth = failure(resolveNodeEdits(nodes, [{ node: TEMPLATE_ID(3), set: { images: ["a.png"] } }, { node: "kind:reference", set: { images: ["b.png"] } }]));
  assert.equal(byBoth.code, "WORKFLOW_EDIT_CONFLICT");
  assert.deepEqual(byBoth.candidates, [TEMPLATE_ID(3)]);
});

test("applyNodeEdits writes size, n and prompt into the one node's data and leaves the rest of the graph as it was", () => {
  const before = structuredClone(SESSION);
  const resolved = ok<{ resolved: ResolvedEdit[] }>(resolveNodeEdits(LISTED(), [
    { node: TEMPLATE_ID(2), set: { size: "1024x1536", n: 2 } },
    { node: TEMPLATE_ID(0), set: { prompt: "a quiet harbour" } },
  ])).resolved;
  const applied = applyNodeEdits(SESSION, resolved);
  assert.deepEqual(SESSION, before);
  const dataOf = (graph: SessionGraph, id: string) => graph.nodes.find((node) => node.id === id)!.data;
  const imageData = dataOf(applied, SESSION_IDS[2]!);
  assert.deepEqual([imageData.size, imageData.n], ["1024x1536", 2]);
  assert.equal(dataOf(applied, SESSION_IDS[0]!).prompt, "a quiet harbour");
  // The loader, and every other key of the edited node, are untouched.
  assert.deepEqual(dataOf(applied, SESSION_IDS[3]!), dataOf(SESSION, SESSION_IDS[3]!));
  assert.deepEqual(Object.keys(imageData).filter((key) => key !== "size" && key !== "n").map((key) => [key, imageData[key]]),
    Object.keys(dataOf(before, SESSION_IDS[2]!)).filter((key) => key !== "size" && key !== "n").map((key) => [key, dataOf(before, SESSION_IDS[2]!)[key]]));
  // Every other node comes through as it was.
  for (const node of applied.nodes) {
    if (node.id === SESSION_IDS[2] || node.id === SESSION_IDS[0]) continue;
    assert.deepEqual(node, before.nodes.find((other) => other.id === node.id));
  }
});

test("applyNodeEdits leaves the graph alone for an image edit: the reference files live outside the saved data", () => {
  const before = structuredClone(SESSION);
  const applied = applyNodeEdits(SESSION, [{ selector: TEMPLATE_ID(3), node: TEMPLATE_ID(3), nodeId: SESSION_IDS[3]!, kind: "reference", set: { images: ["a.png", "b.png"] } }]);
  assert.deepEqual(applied, before);
  assert.deepEqual(SESSION, before);
  assert.deepEqual(applied.nodes.find((node) => node.id === SESSION_IDS[3])!.data, before.nodes.find((node) => node.id === SESSION_IDS[3])!.data);
  assert.equal("images" in applied.nodes.find((node) => node.id === SESSION_IDS[3])!.data, false);
});

test("attachReference writes the loaded element onto the node and clears an older missing mark", () => {
  const before = structuredClone(SESSION);
  const loader = SESSION_IDS[3]!;
  const dataOf = (graph: SessionGraph) => graph.nodes.find((node) => node.id === loader)!.data;
  const attached: AttachedReference = { elementId: "el-7", elementName: "harbour.png", thumbnailUrl: "blob:harbour", refCount: 3 };
  const withImage = attachReference(SESSION, loader, attached);
  assert.deepEqual(dataOf(withImage), { ...dataOf(before), elementId: "el-7", elementName: "harbour.png", thumbnailUrl: "blob:harbour", refCount: 3, missing: false });
  assert.deepEqual(SESSION, before);
  const stale: SessionGraph = { ...SESSION, nodes: SESSION.nodes.map((node) => node.id === loader ? { ...node, data: { ...node.data, missing: true, thumbnailUrl: null } } : node) };
  const overwritten = attachReference(stale, loader, { ...attached, thumbnailUrl: null });
  assert.equal(dataOf(overwritten).missing, false);
  assert.equal(dataOf(overwritten).thumbnailUrl, null);
  assert.equal(dataOf(overwritten).refCount, 3);
});

test("an image-load node feeding a lane of the generator is the generator's reference, and the walk stops there", () => {
  const loader = SESSION_IDS[3]!;
  const generator = SESSION_IDS[2]!;
  assert.equal(referenceFeedsTarget(SESSION, loader, [generator]), true);
  assert.equal(referenceFeedsTarget(SESSION, generator, [generator]), false);
  // The save node takes the generator's result, and the loader reaches the generator: the walk climbs to it.
  assert.equal(referenceFeedsTarget(SESSION, loader, [SESSION_IDS[4]!]), true);
  // A node on the text -> MPW -> generator branch is not a reference.
  assert.equal(referenceFeedsTarget(SESSION, SESSION_IDS[1]!, [generator]), false);
  assert.equal(referenceFeedsTarget(SESSION, SESSION_IDS[0]!, [generator]), false);
});

test("a loader reached through a text -> MPW -> generator branch is still found, and one that feeds nothing is not", () => {
  const graph: SessionGraph = {
    nodes: [
      { id: "t", x: 0, y: 0, data: { nodeType: "text-input", prompt: "x" } },
      { id: "m", x: 0, y: 0, data: { nodeType: "mpw" } },
      { id: "g", x: 0, y: 0, data: { provider: "grok" } },
      { id: "r", x: 0, y: 0, data: { nodeType: "element-reference", elementId: "el-1" } },
      { id: "unconnected", x: 0, y: 0, data: { nodeType: "element-reference", elementId: "el-2" } },
      { id: "s", x: 0, y: 0, data: { nodeType: "image-save" } },
    ],
    edges: [
      { id: "a", source: "t", target: "g", data: {} },
      { id: "b", source: "m", target: "g", data: {} },
      { id: "c", source: "r", target: "m", data: {} },
      { id: "d", source: "g", target: "s", data: {} },
      { id: "loop", source: "s", target: "g", data: {} },
    ],
  };
  assert.equal(referenceFeedsTarget(graph, "r", ["g"]), true);
  assert.equal(referenceFeedsTarget(graph, "r", ["s"]), true);
  assert.equal(referenceFeedsTarget(graph, "unconnected", ["g"]), false);
  assert.equal(referenceFeedsTarget(graph, "unconnected", ["s"]), false);
  assert.equal(referenceFeedsTarget(graph, "g", ["g"]), false);
  // The cycle above must not make the walk run on.
  const cyclic: SessionGraph = { nodes: graph.nodes, edges: [...graph.edges, { id: "back", source: "g", target: "m", data: {} }] };
  assert.equal(referenceFeedsTarget(cyclic, "r", ["s"]), true);
});

test("emptyReferenceNodes names the loaders reaching the target that hold no picture, in the order they are met", () => {
  const graph: SessionGraph = {
    nodes: [
      { id: "g", x: 0, y: 0, data: { provider: "grok" } },
      { id: "empty1", x: 0, y: 0, data: { nodeType: "element-reference" } },
      { id: "empty2", x: 0, y: 0, data: { nodeType: "element-reference", elementId: "el-2", missing: true } },
      { id: "loaded", x: 0, y: 0, data: { nodeType: "element-reference", elementId: "el-3", missing: false } },
      { id: "left", x: 0, y: 0, data: { nodeType: "element-reference", elementName: "left.png" } },
      { id: "unconnected", x: 0, y: 0, data: { nodeType: "element-reference" } },
      { id: "m", x: 0, y: 0, data: { nodeType: "mpw" } },
      { id: "deep", x: 0, y: 0, data: { nodeType: "element-reference" } },
    ],
    edges: [
      { id: "a", source: "empty1", target: "g", data: {} },
      { id: "b", source: "empty2", target: "g", data: {} },
      { id: "c", source: "loaded", target: "g", data: {} },
      { id: "d", source: "left", target: "g", data: {} },
      { id: "e", source: "m", target: "g", data: {} },
      { id: "f", source: "deep", target: "m", data: {} },
    ],
  };
  assert.deepEqual(emptyReferenceNodes(graph, ["g"], new Set()), ["empty1", "empty2", "left", "deep"]);
  // A loader the caller has already filled is not named again; one only reached through MPW still is.
  const filled = new Set(["empty1", "empty2", "left", "deep"]);
  assert.deepEqual(emptyReferenceNodes(graph, ["g"], filled), []);
  assert.deepEqual(emptyReferenceNodes(graph, ["g"], new Set(["empty1", "empty2"])), ["left", "deep"]);
  assert.deepEqual(emptyReferenceNodes(graph, ["unconnected"], new Set()), []);
  // A loader with a picture hung on it is not empty.
  const withImage = attachReference(graph, "left", { elementId: "el-9", elementName: "nine.png", thumbnailUrl: null, refCount: 1 });
  assert.deepEqual(emptyReferenceNodes(withImage, ["g"], new Set(["empty1", "empty2"])), ["deep"]);
  assert.deepEqual(emptyReferenceNodes(withImage, ["g"], new Set(["empty1", "empty2", "deep"])), []);
});

test("--prompt on a styling node is refused with a pointer to its options and photo slots", () => {
  const slots = { person: { referencePaths: ["/p/model.png"] }, top: { referencePaths: ["/p/top.png"] } };
  const graph = sessionGraphOfTemplate({
    nodes: [{ id: "styling", type: "textNode", data: { kind: "text", prompt: composeStylingPrompt(undefined, { person: ["/p/model.png"], top: ["/p/top.png"] }), styling: {}, slots } },
      oldNode("gen", "generator")],
    edges: [oldEdge("e1", "styling", "gen")],
  });
  const replaced = withTargetPrompt(graph, ["gen"], "something else");
  assert.equal(replaced.ok, false);
  const refused = replaced as Extract<typeof replaced, { ok: false }>;
  assert.deepEqual([refused.code, refused.candidates], ["WORKFLOW_PROMPT_UNCLEAR", ["styling"]]);
  assert.match(refused.message, /styling node styling/);
});
