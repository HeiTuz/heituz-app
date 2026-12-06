import test from "node:test";
import assert from "node:assert/strict";
import {
  NODE_TYPE_REGISTRY, PICK_DATA_NODE_TYPE, PICK_PARAM_KEYS, PICK_RENDERER, RUNTIME_DATA_FIELDS, WORKFLOW_NODE_TYPES, WORKFLOW_SCHEMA_ID,
  bindingFor, canvasGraphToWorkflow, isDerivedImageNodeType, isPickCanvasNode, isPickNodeType, pickBindingOf, pickIndexOf, pickOutputOf,
  pickUpstreamFromSplit, pickUpstreamOfCanvas, pickUpstreamOfWorkflow, resolvePick, savedPickOutput, validateWorkflow, workflowTypeOfCanvasNode,
  type PickBinding, type Workflow,
} from "../shared/index.ts";
import { nodeCatalog } from "../shared/workflow/catalog.ts";
import { NODE_PARAM_SPECS, validateAgentWorkflow } from "../shared/workflow/parameters.ts";
import { workflowToCanvasGraph } from "../shared/workflow/toCanvas.ts";
import { pickIsAvailable, splitStateOf } from "../ui/src/lib/splitNode.ts";

/**
 * The shared contract of the pick node (image.pick): registry, ports, catalog, validation, canvas conversion, the runtime field and the
 * one judgement (`resolvePick`) the app, the server's planner and the CLI all use. Nothing here may change a graph without a pick node.
 */

const node = (id: string, type: string, params: Record<string, unknown> = {}) => ({ id, type, typeVersion: 1, params, ui: { x: 0, y: 0 } });
const edge = (from: [string, string], to: [string, string], index = 0) =>
  ({ from: { node: from[0], port: from[1] }, to: { node: to[0], port: to[1] }, index });
const workflow = (nodes: Workflow["nodes"], edges: Workflow["edges"]): Workflow => ({ schema: WORKFLOW_SCHEMA_ID, nodes, edges, exposed: [] });
const codes = (input: unknown) => validateWorkflow(input).issues.map((issue) => issue.code);

type CanvasNode = { id: string; x: number; y: number; type?: string; data: Record<string, unknown> };
type CanvasEdge = { id: string; source: string; target: string; data: Record<string, unknown> };
const canvasNode = (id: string, type: string | undefined, data: Record<string, unknown> = {}): CanvasNode => ({ id, x: 0, y: 0, ...(type === undefined ? {} : { type }), data });
const canvasEdge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string): CanvasEdge =>
  ({ id, source, target, data: { sourceHandle, targetHandle } });

const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);
const layerItems = [
  { filename: "base_1.png", role: "base", index: 1, url: "/generated/base_1.png" },
  { filename: "layer_2.png", role: "layer", index: 2 },
  { filename: "layer_3.png", role: "layer", index: 3 },
];
const layersSplit = (patch: Record<string, unknown> = {}) => ({ engine: "kie-layers", state: "ready", requestId: "layers_one", items: layerItems, pick: null, ...patch });
const cut = (index: number, hash = HASH) => ({ filename: `segments/${hash}/${index}.png`, role: "segment", index });
const segmentSplit = (patch: Record<string, unknown> = {}) => ({ engine: "cloud-segment", state: "ready", requestId: null, sourceHash: HASH, items: [cut(0), cut(1), cut(2)], pick: null, ...patch });

const layersUpstream = (patch: Record<string, unknown> = {}) => pickUpstreamFromSplit("layers", "image.layers", layersSplit(patch));
const segmentUpstream = (patch: Record<string, unknown> = {}) => pickUpstreamFromSplit("seg", "image.segment", segmentSplit(patch));
const binding = (filename: string, requestId: string | null = "layers_one"): PickBinding => ({ filename, requestId });

test("the registry lists the pick node with the list of a split node in and one image out", () => {
  assert.equal(WORKFLOW_NODE_TYPES.includes("image.pick"), true);
  const spec = NODE_TYPE_REGISTRY["image.pick"];
  assert.equal(spec.typeVersion, 1);
  assert.equal(spec.renderer, PICK_RENDERER);
  assert.equal(spec.dataNodeType, PICK_DATA_NODE_TYPE);
  assert.deepEqual(spec.inputs, { images: { type: "image[]", many: false } });
  assert.deepEqual(spec.outputs, { image: { type: "image" } });
  assert.equal(nodeCatalog().types.find((entry) => entry.type === "image.pick")?.execution, "app-only");
  // The renderer is its own: no other node type shares it.
  assert.equal(Object.values(NODE_TYPE_REGISTRY).filter((entry) => entry.renderer === PICK_RENDERER).length, 1);
});

test("the type guards know the pick node and count it, with the split nodes, as derived", () => {
  assert.equal(isPickNodeType("image.pick"), true);
  assert.equal(isPickNodeType("image.layers"), false);
  for (const type of ["image.layers", "image.segment", "image.pick"]) assert.equal(isDerivedImageNodeType(type), true, type);
  for (const type of ["image.generate", "image.save", "video.generate", undefined, 3]) assert.equal(isDerivedImageNodeType(type), false, String(type));
});

test("a canvas node resolves to the pick type from its renderer or its persisted node type, never to a generation node", () => {
  const shapes = [{ type: "pickNode", data: {} }, { data: { nodeType: "image-pick" } }, { type: "imageNode", data: { nodeType: "image-pick" } }];
  for (const shape of shapes) {
    assert.equal(isPickCanvasNode(shape), true);
    assert.equal(workflowTypeOfCanvasNode(shape), "image.pick");
  }
  assert.equal(isPickCanvasNode({ type: "imageNode", data: {} }), false);
  assert.equal(workflowTypeOfCanvasNode({ type: "layersNode", data: {} }), "image.layers");
  assert.equal(workflowTypeOfCanvasNode({ type: "imageNode", data: {} }), "image.generate");
});

test("pickIndex is the one parameter: a non-negative integer or null; anything else is refused, and a binding is not a parameter", () => {
  assert.deepEqual([...PICK_PARAM_KEYS].sort(), Object.keys(NODE_PARAM_SPECS["image.pick"]).sort());
  const issues = (params: Record<string, unknown>) => validateAgentWorkflow(workflow([node("up", "image.layers"), node("pick", "image.pick", params)], [edge(["up", "images"], ["pick", "images"])])).issues;
  for (const value of [0, 1, 7, null]) assert.deepEqual(issues({ pickIndex: value }), [], String(value));
  for (const value of [-1, 1.5, "2", true, {}, []]) assert.deepEqual(issues({ pickIndex: value }).map((issue) => issue.code), ["PARAM_INVALID"], JSON.stringify(value));
  assert.deepEqual(issues({}), []);
  // The run fact is never an authored parameter.
  assert.deepEqual(issues({ pickBinding: { filename: "a.png", requestId: null } }).map((issue) => issue.code), ["PARAM_UNKNOWN"]);
  for (const key of ["prompt", "model", "size"]) assert.deepEqual(issues({ [key]: "x" }).map((issue) => issue.code), ["PARAM_UNKNOWN"], key);
});

test("the runtime fields name the binding, so a template, an export and a copy do not carry it", () => {
  assert.equal(RUNTIME_DATA_FIELDS.has("pickBinding"), true);
  assert.equal(RUNTIME_DATA_FIELDS.has("pickIndex"), false);
});

test("a pick node's list input takes a split node's images and nothing else", () => {
  for (const type of ["image.layers", "image.segment"]) {
    const base = [node("up", "image.generate"), node("split", type), node("pick", "image.pick")];
    const wired = (...extra: Workflow["edges"]) => workflow(base, [edge(["up", "image"], ["split", "source"]), ...extra]);
    assert.deepEqual(codes(wired(edge(["split", "images"], ["pick", "images"]))), [], type);
    // the single picked image of a split node is not the list
    assert.deepEqual(codes(wired(edge(["split", "image"], ["pick", "images"]))), ["CAPABILITY_LIMIT_EXCEEDED"], type);
    assert.deepEqual(codes(wired(edge(["split", "images"], ["pick", "source"]))), ["EDGE_PORT_UNKNOWN"], type);
  }
  const nodes = [node("gen", "image.generate"), node("el", "element.reference"), node("pick", "image.pick"), node("other", "image.pick"), node("t", "text.input")];
  // a generation batch, a single image, an element's refs, another pick and text
  assert.deepEqual(codes(workflow(nodes, [edge(["gen", "images"], ["pick", "images"])])), ["CAPABILITY_LIMIT_EXCEEDED"]);
  assert.deepEqual(codes(workflow(nodes, [edge(["gen", "image"], ["pick", "images"])])), ["CAPABILITY_LIMIT_EXCEEDED"]);
  assert.deepEqual(codes(workflow(nodes, [edge(["el", "refs"], ["pick", "images"])])), ["CAPABILITY_LIMIT_EXCEEDED"]);
  assert.deepEqual(codes(workflow(nodes, [edge(["other", "image"], ["pick", "images"])])), ["CAPABILITY_LIMIT_EXCEEDED"]);
  assert.deepEqual(codes(workflow(nodes, [edge(["t", "text"], ["pick", "images"])])), ["EDGE_TYPE_MISMATCH"]);
  // a second edge into the one list port
  assert.deepEqual(codes(workflow([node("l1", "image.layers"), node("l2", "image.segment"), node("pick", "image.pick")],
    [edge(["l1", "images"], ["pick", "images"]), edge(["l2", "images"], ["pick", "images"])])), ["PORT_MULTIPLE_EDGES"]);
});

test("a pick node's image feeds what a split node's image feeds, and the batch rule for everything else is unchanged", () => {
  const nodes = [node("layers", "image.layers"), node("pick", "image.pick"), node("gen", "image.generate"), node("mpw", "mpw.enhance"), node("video", "video.generate"),
    node("save", "image.save"), node("again", "image.layers")];
  const into = (...extra: Workflow["edges"]) => workflow(nodes, [edge(["layers", "images"], ["pick", "images"]), ...extra]);
  for (const target of [["gen", "source"], ["gen", "refs"], ["mpw", "refs"], ["video", "refs"], ["save", "images"], ["again", "source"]] as const) {
    assert.deepEqual(codes(into(edge(["pick", "image"], [target[0], target[1]]))), [], target.join("."));
  }
  // the pick has no list output
  assert.deepEqual(codes(into(edge(["pick", "images"], ["save", "images"]))), ["EDGE_PORT_UNKNOWN"]);
  const batch = [node("a", "image.generate"), node("b", "image.generate"), node("save2", "image.save")];
  assert.deepEqual(codes(workflow(batch, [edge(["a", "images"], ["save2", "images"])])), []);
  assert.deepEqual(codes(workflow(batch, [edge(["a", "images"], ["b", "refs"])])), ["CAPABILITY_LIMIT_EXCEEDED"]);
});

test("a canvas pick node converts to its own type, keeps only pickIndex as a parameter, and round-trips through the canvas", () => {
  const graph = {
    nodes: [
      canvasNode("up", "imageNode", { provider: "oauth", model: "m" }),
      canvasNode("layers", "layersNode", { nodeType: "image-layers", split: layersSplit() }),
      // what the app puts on a node it loads: the generic image keys, a result and the runtime fields
      canvasNode("pick", "pickNode", { nodeType: "image-pick", pickIndex: 2, pickBinding: binding("layer_2.png"), prompt: "", model: "x", size: "1:1", status: "ready",
        serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png" }),
      canvasNode("gen", "imageNode", {}),
    ],
    edges: [
      canvasEdge("e1", "up", "layers", "image-out", "source-in"),
      canvasEdge("e2", "layers", "pick", "images-out", "images-in"),
      canvasEdge("e3", "pick", "gen", "image-out", "img1"),
    ],
  };
  const converted = canvasGraphToWorkflow(graph);
  const pick = converted.nodes.find((entry) => entry.id === "pick")!;
  assert.equal(pick.type, "image.pick");
  assert.deepEqual(pick.params, { pickIndex: 2 });
  assert.deepEqual(converted.edges.map((entry) => [entry.from, entry.to]), [
    [{ node: "up", port: "image" }, { node: "layers", port: "source" }],
    [{ node: "layers", port: "images" }, { node: "pick", port: "images" }],
    [{ node: "pick", port: "image" }, { node: "gen", port: "source" }],
  ]);
  assert.deepEqual(validateWorkflow(converted), { ok: true, issues: [] });
  assert.deepEqual(validateAgentWorkflow(converted).issues, []);

  const back = workflowToCanvasGraph(converted);
  const byId = new Map(back.nodes.map((entry) => [entry.id, entry] as const));
  assert.equal(byId.get("pick")!.type, "pickNode");
  assert.deepEqual(byId.get("pick")!.data, { pickIndex: 2, nodeType: "image-pick" });
  assert.deepEqual(back.edges.map((entry) => [entry.data.sourceHandle, entry.data.targetHandle]), [["image-out", "source-in"], ["images-out", "images-in"], ["image-out", "img1"]]);
  // what the server keeps of the canvas (no renderer) converts back to the same workflow
  const stored = { nodes: back.nodes.map(({ type: _type, ...rest }) => rest), edges: back.edges };
  assert.deepEqual(canvasGraphToWorkflow(stored).nodes.map((entry) => entry.type), converted.nodes.map((entry) => entry.type));
});

test("any edge into a pick node lands on its images port, whatever its handles say, and is then judged by the rule", () => {
  const into = (sourceType: string, sourceData: Record<string, unknown>, sourceHandle: string, targetHandle: string) => canvasGraphToWorkflow({
    nodes: [canvasNode("s", sourceType, sourceData), canvasNode("pick", "pickNode", { nodeType: "image-pick" })],
    edges: [canvasEdge("e", "s", "pick", sourceHandle, targetHandle)],
  });
  assert.deepEqual(codes(into("layersNode", { nodeType: "image-layers" }, "images-out", "images-in")), []);
  assert.deepEqual(codes(into("layersNode", { nodeType: "image-layers" }, "image-out", "images-in")), ["CAPABILITY_LIMIT_EXCEEDED"]);
  assert.deepEqual(codes(into("layersNode", { nodeType: "image-layers" }, "images-out", "target-left")), []);
  assert.deepEqual(codes(into("imageNode", {}, "images-out", "images-in")), ["CAPABILITY_LIMIT_EXCEEDED"]);
  assert.deepEqual(codes(into("elementReferenceNode", { nodeType: "element-reference" }, "refs", "refs-in")), ["CAPABILITY_LIMIT_EXCEEDED"]);
});

test("pickIndexOf and pickBindingOf read data from disk defensively", () => {
  for (const value of [0, 1, 40]) assert.equal(pickIndexOf({ pickIndex: value }), value);
  for (const value of [-1, 1.5, "1", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) assert.equal(pickIndexOf({ pickIndex: value }), null, String(value));
  assert.equal(pickIndexOf(undefined), null);
  assert.deepEqual(pickBindingOf({ pickBinding: { filename: "a.png", requestId: "r" } }), { filename: "a.png", requestId: "r" });
  assert.deepEqual(pickBindingOf({ pickBinding: { filename: "a.png", requestId: null } }), { filename: "a.png", requestId: null });
  for (const bad of [null, "a.png", [], {}, { filename: "a.png" }, { filename: "a.png", requestId: 3 }, { filename: "a.png", requestId: "" }, { filename: "", requestId: null },
    { filename: "../a.png", requestId: null }, { filename: "x/a.png", requestId: null }, { filename: "a\\b.png", requestId: null }, { filename: "a.png?x", requestId: null }, { filename: "..", requestId: null }]) {
    assert.equal(pickBindingOf({ pickBinding: bad }), null, JSON.stringify(bad));
  }
});

test("the upstream reads layer and cut-out items by the page's own rules and drops what has not the shape", () => {
  const layers = layersUpstream();
  assert.deepEqual(layers.candidates.map((entry) => [entry.index, entry.role, entry.file]), [[1, "base", "base_1.png"], [2, "layer", "layer_2.png"], [3, "layer", "layer_3.png"]]);
  assert.equal(layers.requestId, "layers_one");
  assert.equal(layers.state, "ready");
  // no index 0 for a layer, no role other than base|layer, no folder in a layer's name, an unknown state reads idle, an empty request id is none
  const noisy = layersUpstream({ state: "melting", requestId: "", items: [
    { filename: "zero.png", role: "layer", index: 0 }, { filename: "seg.png", role: "segment", index: 4 }, { filename: "a/b.png", role: "layer", index: 5 },
    { filename: "frac.png", role: "layer", index: 1.5 }, { filename: "ok.png", role: "layer", index: 6 }, { filename: "dup.png", role: "layer", index: 6 }, null, "x",
  ] });
  assert.deepEqual(noisy.candidates.map((entry) => entry.file), ["ok.png"]);
  assert.equal(noisy.state, "idle");
  assert.equal(noisy.requestId, null);

  const segments = segmentUpstream();
  assert.deepEqual(segments.candidates.map((entry) => [entry.index, entry.file]), [[0, `seg_${HASH}_0.png`], [1, `seg_${HASH}_1.png`], [2, `seg_${HASH}_2.png`]]);
  assert.equal(segments.candidates[0]!.filename, `segments/${HASH}/0.png`);
  // the hash of the result wins; without one the folder of the first cut-out does; a cut-out of another folder is no candidate
  assert.deepEqual(segmentUpstream({ sourceHash: undefined, items: [cut(0), cut(1, OTHER_HASH)] }).candidates.map((entry) => entry.file), [`seg_${HASH}_0.png`]);
  assert.deepEqual(segmentUpstream({ items: [cut(0), cut(1, OTHER_HASH)] }).candidates.map((entry) => entry.file), [`seg_${HASH}_0.png`]);
  assert.deepEqual(segmentUpstream({ sourceHash: "short", items: [cut(3, OTHER_HASH)] }).candidates.map((entry) => entry.file), [`seg_${OTHER_HASH}_3.png`]);
  // a flat file is no cut-out; a layer is no segment candidate and the reverse
  assert.deepEqual(segmentUpstream({ items: [{ filename: "flat.png", role: "segment", index: 0 }, { filename: "base_1.png", role: "base", index: 1 }, cut(-1)] }).candidates, []);
  assert.deepEqual(pickUpstreamFromSplit("seg", "image.segment", { ...layersSplit() }).candidates, []);
  assert.deepEqual(pickUpstreamFromSplit("layers", "image.layers", segmentSplit()).candidates, []);
  // a split field that is no object lists nothing
  for (const raw of [undefined, null, "x", 3, []]) assert.deepEqual(pickUpstreamFromSplit("layers", "image.layers", raw), { nodeId: "layers", type: "image.layers", state: "idle", requestId: null, candidates: [] });
});

test("the candidates are the files the page's own split state offers, so a pick can be made of exactly those", () => {
  const layersState = splitStateOf({ split: layersSplit() as never });
  assert.deepEqual(layersUpstream().candidates.map((entry) => entry.file).sort(), layersState.items.map((item) => item.filename).sort());
  const state = splitStateOf({ split: segmentSplit() as never }, "cloud-segment");
  const upstream = segmentUpstream();
  assert.equal(upstream.candidates.length, state.items.length);
  for (const candidate of upstream.candidates) assert.equal(pickIsAvailable(state, candidate.file), true, candidate.file);
});

test("resolvePick: every state of the table", () => {
  const up = layersUpstream();
  const one = binding("layer_2.png");
  // no upstream, and an upstream with nothing in it
  assert.deepEqual(resolvePick(null, 2, one), { state: "noSource", candidates: [], criterion: null, file: null });
  assert.equal(resolvePick(layersUpstream({ items: [], state: "idle", requestId: null }), 2, one).state, "noResult");
  assert.equal(resolvePick(layersUpstream({ items: [], state: "idle", requestId: null }), null, null).state, "noResult");
  // a binding that agrees with the criterion item is the output
  const ready = resolvePick(up, 2, one);
  assert.equal(ready.state, "ready");
  assert.equal(ready.file, "layer_2.png");
  assert.equal(ready.criterion?.index, 2);
  assert.equal(ready.candidates.length, 3);
  // a binding that does not: another file, another index, no index, an index with no item
  assert.equal(resolvePick(up, 2, binding("layer_3.png")).state, "stale");
  assert.equal(resolvePick(up, 3, one).state, "stale");
  assert.equal(resolvePick(up, null, one).state, "stale");
  assert.equal(resolvePick(up, 9, one).state, "stale");
  assert.equal(resolvePick(up, 2, binding("gone.png")).state, "stale");
  assert.equal(resolvePick(up, 2, one).file, "layer_2.png");
  // no binding
  assert.deepEqual([resolvePick(up, null, null).state, resolvePick(up, null, null).file], ["unpicked", null]);
  assert.equal(resolvePick(up, 9, null).state, "indexMissing");
  assert.equal(resolvePick(up, 9, null).criterion, null);
  const unbound = resolvePick(up, 3, null);
  assert.deepEqual([unbound.state, unbound.file, unbound.criterion?.file], ["unbound", null, "layer_3.png"]);
});

test("resolvePick: the upstream's request decides only while it is ready on both sides", () => {
  const one = binding("layer_2.png", "layers_one");
  // another request in a ready upstream: the pick is out of date even when the same file name came back (a trashed name that was reused)
  assert.equal(resolvePick(layersUpstream({ requestId: "layers_two" }), 2, one).state, "stale");
  // running again (new request id, old items still listed), in doubt, or failed (no id): the old result is still the one the pick was made from
  for (const patch of [{ state: "submitting", requestId: "layers_two" }, { state: "running", requestId: "layers_two" }, { state: "doubt", requestId: "layers_two" }, { state: "failed", requestId: null }, { state: "failed", requestId: "layers_two" }]) {
    assert.equal(resolvePick(layersUpstream(patch), 2, one).state, "ready", JSON.stringify(patch));
  }
  // a pick made while the upstream had no request id (or was not ready) names none: the file decides
  assert.equal(resolvePick(layersUpstream({ requestId: "layers_two" }), 2, binding("layer_2.png", null)).state, "ready");
  assert.equal(resolvePick(layersUpstream({ requestId: null }), 2, one).state, "ready");
  // a new result that has other files is stale whatever the ids say
  assert.equal(resolvePick(layersUpstream({ items: [{ filename: "n_1.png", role: "base", index: 1 }, { filename: "n_2.png", role: "layer", index: 2 }], requestId: "layers_two" }), 2, one).state, "stale");
  assert.equal(resolvePick(layersUpstream({ items: [{ filename: "n_1.png", role: "base", index: 1 }, { filename: "n_2.png", role: "layer", index: 2 }], state: "failed", requestId: null }), 2, one).state, "stale");
});

test("resolvePick: a cut-out is chosen by its promoted copy, and a result of another picture is stale", () => {
  const promoted = (index: number, hash = HASH): PickBinding => ({ filename: `seg_${hash}_${index}.png`, requestId: null });
  assert.equal(resolvePick(segmentUpstream(), 1, promoted(1)).state, "ready");
  assert.equal(resolvePick(segmentUpstream(), 1, promoted(2)).state, "stale");
  // the same index of another source's cut-outs is another file
  assert.equal(resolvePick(segmentUpstream({ sourceHash: OTHER_HASH, items: [cut(0, OTHER_HASH), cut(1, OTHER_HASH)] }), 1, promoted(1)).state, "stale");
  // a segment result may start at 0
  assert.equal(resolvePick(segmentUpstream(), 0, promoted(0)).state, "ready");
  assert.equal(resolvePick(segmentUpstream(), 0, null).state, "unbound");
  assert.equal(resolvePick(segmentUpstream({ items: [] }), 0, promoted(0)).state, "noResult");
});

test("the output and the binding a choice makes", () => {
  assert.deepEqual(pickOutputOf("layer_2.png"), { serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png" });
  assert.deepEqual(pickOutputOf("a b#c.png"), { serverNodeId: "a b#c", imageUrl: "/generated/a%20b%23c.png" });
  const up = layersUpstream();
  assert.deepEqual(bindingFor(up, up.candidates[1]!), { filename: "layer_2.png", requestId: "layers_one" });
  // an upstream that is not ready names no request
  const failed = layersUpstream({ state: "failed", requestId: null });
  assert.deepEqual(bindingFor(failed, failed.candidates[1]!), { filename: "layer_2.png", requestId: null });
  const running = layersUpstream({ state: "running" });
  assert.deepEqual(bindingFor(running, running.candidates[1]!), { filename: "layer_2.png", requestId: null });
  const segments = segmentUpstream();
  assert.deepEqual(bindingFor(segments, segments.candidates[2]!), { filename: `seg_${HASH}_2.png`, requestId: null });
  // a binding made by choosing is read back as ready
  assert.equal(resolvePick(up, 2, bindingFor(up, up.candidates[1]!)).state, "ready");
});

test("savedPickOutput accepts the stored output only when it is the one the judgement gives", () => {
  const up = layersUpstream();
  const good = { pickIndex: 2, pickBinding: binding("layer_2.png"), serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png" };
  assert.deepEqual(savedPickOutput(up, good), { ok: true, filename: "layer_2.png", url: "/generated/layer_2.png" });
  // one half of the pair, or a pair that names another file, is no output
  assert.deepEqual(savedPickOutput(up, { ...good, imageUrl: undefined }), { ok: false, reason: "mismatch" });
  assert.deepEqual(savedPickOutput(up, { ...good, serverNodeId: undefined }), { ok: false, reason: "mismatch" });
  assert.deepEqual(savedPickOutput(up, { ...good, serverNodeId: "layer_3", imageUrl: "/generated/layer_3.png" }), { ok: false, reason: "mismatch" });
  assert.deepEqual(savedPickOutput(up, { pickIndex: 2, pickBinding: binding("layer_2.png") }), { ok: false, reason: "mismatch" });
  // the stored output of a pick the judgement does not call ready is refused with the judgement's own reason
  assert.deepEqual(savedPickOutput(up, { ...good, pickBinding: binding("layer_2.png", "layers_old") }), { ok: false, reason: "stale" });
  assert.deepEqual(savedPickOutput(up, { pickIndex: 2, serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png" }), { ok: false, reason: "unbound" });
  assert.deepEqual(savedPickOutput(up, { pickIndex: null }), { ok: false, reason: "unpicked" });
  assert.deepEqual(savedPickOutput(up, { pickIndex: 9 }), { ok: false, reason: "indexMissing" });
  assert.deepEqual(savedPickOutput(null, good), { ok: false, reason: "noSource" });
  assert.deepEqual(savedPickOutput(layersUpstream({ items: [] }), good), { ok: false, reason: "noResult" });
  assert.deepEqual(savedPickOutput(up, undefined), { ok: false, reason: "unpicked" });
});

test("the canvas and the workflow adapters find the same upstream in the same graph", () => {
  const split = layersSplit();
  const wired = (sourceHandle: string, extra: CanvasEdge[] = [], extraNodes: CanvasNode[] = []) => ({
    nodes: [
      canvasNode("up", "imageNode", { provider: "oauth", model: "m" }),
      canvasNode("layers", "layersNode", { nodeType: "image-layers", split }),
      canvasNode("seg", "segmentNode", { nodeType: "image-segment", split: segmentSplit() }),
      canvasNode("gen", "imageNode", {}),
      canvasNode("pick", "pickNode", { nodeType: "image-pick", pickIndex: 2 }),
      ...extraNodes,
    ],
    edges: [canvasEdge("e0", "up", "layers", "image-out", "source-in"), canvasEdge("e1", "layers", "pick", sourceHandle, "images-in"), ...extra],
  });
  const adapt = (graph: ReturnType<typeof wired>) => {
    const workflowGraph = canvasGraphToWorkflow(graph);
    const data = new Map(graph.nodes.map((entry) => [entry.id, entry.data] as const));
    return {
      canvas: pickUpstreamOfCanvas(graph.nodes, graph.edges.map((entry) => ({ source: entry.source, target: entry.target, sourceHandle: entry.data.sourceHandle as string })), "pick"),
      logical: pickUpstreamOfWorkflow(workflowGraph, (id) => data.get(id), "pick"),
    };
  };
  const cases: Array<[string, ReturnType<typeof wired>, boolean]> = [
    ["the list handle", wired("images-out"), true],
    ["the single-image handle", wired("image-out"), false],
    ["a second edge", wired("images-out", [canvasEdge("e2", "seg", "pick", "images-out", "images-in")]), false],
    ["no edge", { ...wired("images-out"), edges: [canvasEdge("e0", "up", "layers", "image-out", "source-in")] }, false],
    ["a generation node's batch", { ...wired("images-out"), edges: [canvasEdge("e1", "gen", "pick", "images-out", "images-in")] }, false],
    ["a segment node's list", { ...wired("images-out"), edges: [canvasEdge("e1", "seg", "pick", "images-out", "images-in")] }, true],
  ];
  for (const [name, graph, found] of cases) {
    const { canvas, logical } = adapt(graph);
    assert.deepEqual(canvas, logical, name);
    assert.equal(canvas !== null, found, name);
  }
  const { canvas } = adapt(wired("images-out"));
  assert.deepEqual(canvas, layersUpstream());
  assert.equal(resolvePick(canvas, 2, binding("layer_2.png")).state, "ready");
});

test("an upstream is a split node's: a node of another type with a split field is no upstream", () => {
  const nodes = [canvasNode("gen", "imageNode", { split: layersSplit() }), canvasNode("pick", "pickNode", { nodeType: "image-pick" })];
  assert.equal(pickUpstreamOfCanvas(nodes, [{ source: "gen", target: "pick", sourceHandle: "images-out" }], "pick"), null);
  assert.equal(pickUpstreamOfCanvas(nodes, [{ source: "missing", target: "pick", sourceHandle: "images-out" }], "pick"), null);
  const logical = workflow([node("gen", "image.generate"), node("pick", "image.pick")], [edge(["gen", "images"], ["pick", "images"])]);
  assert.equal(pickUpstreamOfWorkflow(logical, () => ({ split: layersSplit() }), "pick"), null);
});
