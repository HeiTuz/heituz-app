import test from "node:test";
import assert from "node:assert/strict";
import {
  LAYERS_DEFAULT_MAX_IMAGES, LAYERS_DEFAULT_SIZE, LAYERS_MAX_IMAGES_MAX, LAYERS_MAX_IMAGES_MIN, LAYERS_PROMPT_MAX, LAYERS_SIZES,
  NODE_TYPE_REGISTRY, RUNTIME_DATA_FIELDS, SPLIT_DATA_NODE_TYPES, SPLIT_NODE_TYPES, SPLIT_PARAM_KEYS, SPLIT_RENDERERS, SPLIT_THUMB_MAX_CHARS, WORKFLOW_SCHEMA_ID,
  assignInputPorts, canvasGraphToWorkflow, isSplitThumbRef, layersPromptProblem, splitNodeTypeOfCanvasNode, validateWorkflow, workflowTypeOfCanvasNode,
  type Workflow,
} from "../shared/index.ts";
import { nodeCatalog } from "../shared/workflow/catalog.ts";
import { NODE_PARAM_SPECS, validateAgentWorkflow } from "../shared/workflow/parameters.ts";
import { workflowToCanvasGraph } from "../shared/workflow/toCanvas.ts";
import { sessionGraphOfTemplate, workflowNodeKind, workflowTargets } from "../bin/lib/workflowGraph.ts";
import { workflowRenderer } from "../ui/src/lib/workflowPrompt.ts";
import { TEMPLATE_FILE_KIND, TEMPLATE_FILE_VERSION, buildTemplateFile, parseTemplateFile } from "../lib/nodeTemplateFile.ts";

/**
 * The shared contract of the two split nodes (image.layers, image.segment): registry, ports, catalog, validation, canvas conversion
 * and the runtime field. The nodes are app-only, so none of this may change a graph that has no split node.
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

test("the layers prompt rule answers for a plain prompt, a long one and the bbox forms", () => {
  assert.equal(layersPromptProblem(""), null);
  assert.equal(layersPromptProblem("split the sky from the hill"), null);
  assert.equal(layersPromptProblem("x".repeat(LAYERS_PROMPT_MAX)), null);
  assert.equal(layersPromptProblem("x".repeat(LAYERS_PROMPT_MAX + 1)), "LAYERS_PROMPT_INVALID");
  assert.equal(layersPromptProblem("<bbox>10 20 30 40</bbox>"), null);
  for (const bad of ["<bbox>10 20 30</bbox>", "<bbox>30 20 10 40</bbox>", "<bbox>0 0 1001 10</bbox>", "<bbox></bbox>"]) assert.equal(layersPromptProblem(bad), "LAYERS_BBOX_INVALID", bad);
});

test("the registry lists both split nodes with one image in and an image and its list out", () => {
  assert.deepEqual([...SPLIT_NODE_TYPES], ["image.layers", "image.segment"]);
  for (const type of SPLIT_NODE_TYPES) {
    const spec = NODE_TYPE_REGISTRY[type];
    assert.equal(spec.type, type);
    assert.equal(spec.typeVersion, 1);
    assert.equal(spec.renderer, SPLIT_RENDERERS[type]);
    assert.equal(spec.dataNodeType, SPLIT_DATA_NODE_TYPES[type]);
    assert.deepEqual(spec.inputs, { source: { type: "image", many: false } });
    // `image` first: it is the output an edge without a handle leaves from.
    assert.deepEqual(Object.entries(spec.outputs), [["image", { type: "image" }], ["images", { type: "image[]" }]]);
  }
  assert.deepEqual([SPLIT_RENDERERS["image.layers"], SPLIT_RENDERERS["image.segment"]], ["layersNode", "segmentNode"]);
  assert.deepEqual([SPLIT_DATA_NODE_TYPES["image.layers"], SPLIT_DATA_NODE_TYPES["image.segment"]], ["image-layers", "image-segment"]);
});

test("the catalog calls both app-only and advertises the layers parameters, not prompt or size", () => {
  const catalog = nodeCatalog();
  for (const type of SPLIT_NODE_TYPES) assert.equal(catalog.types.find((entry) => entry.type === type)?.execution, "app-only");
  assert.deepEqual(Object.keys(NODE_PARAM_SPECS["image.layers"]), ["layersPrompt", "layersSize", "maxImages", "textRecognition"]);
  assert.deepEqual(NODE_PARAM_SPECS["image.segment"], {});
  const specs = NODE_PARAM_SPECS["image.layers"];
  assert.equal(specs.layersPrompt?.maxLength, LAYERS_PROMPT_MAX);
  assert.deepEqual(specs.layersSize?.enum, [...LAYERS_SIZES]);
  assert.equal(specs.layersSize?.default, LAYERS_DEFAULT_SIZE);
  assert.equal(specs.maxImages?.minimum, LAYERS_MAX_IMAGES_MIN);
  assert.equal(specs.maxImages?.maximum, LAYERS_MAX_IMAGES_MAX);
  assert.equal(specs.maxImages?.default, LAYERS_DEFAULT_MAX_IMAGES);
  assert.equal(specs.textRecognition?.default, false);
});

test("an authored layers node is checked against its limits and the segment node takes no parameter", () => {
  const issues = (params: Record<string, unknown>, type = "image.layers") =>
    validateAgentWorkflow(workflow([node("a", "image.generate"), node("s", type, params)], [edge(["a", "image"], ["s", "source"])])).issues;
  assert.deepEqual(issues({ layersPrompt: "keep the sign <bbox>10 20 300 400</bbox>", layersSize: "1.5K", maxImages: 12, textRecognition: true }), []);
  assert.deepEqual(issues({}), []);
  for (const bad of [{ maxImages: 1 }, { maxImages: 101 }, { maxImages: 2.5 }, { layersSize: "4K" }, { textRecognition: "yes" }, { layersPrompt: "x".repeat(2001) }]) {
    assert.equal(issues(bad).some((issue) => issue.code === "PARAM_INVALID"), true, JSON.stringify(bad).slice(0, 60));
  }
  const box = issues({ layersPrompt: "<bbox>30 20 10 40</bbox>" });
  assert.deepEqual(box.map((issue) => [issue.code, issue.path]), [["PARAM_INVALID", "nodes.1.params.layersPrompt"]]);
  // The names a generation node uses are not accepted: nothing generic may read a layer description as a prompt.
  for (const key of ["prompt", "size"]) assert.deepEqual(issues({ [key]: "x" }).map((issue) => issue.code), ["PARAM_UNKNOWN"], key);
  assert.deepEqual(issues({ maxImages: 5 }, "image.segment").map((issue) => issue.code), ["PARAM_UNKNOWN"]);
});

test("a split node's image feeds a source, a reference and a save node; its list feeds save nodes only", () => {
  for (const type of SPLIT_NODE_TYPES) {
    const base = [node("up", "image.generate"), node("split", type), node("gen", "image.generate"), node("save", "image.save")];
    const withEdges = (...extra: Workflow["edges"]) => workflow(base, [edge(["up", "image"], ["split", "source"]), ...extra]);
    assert.deepEqual(codes(withEdges()), [], type);
    // `image` -> source and -> refs (an image feeds the image[] port)
    assert.deepEqual(codes(withEdges(edge(["split", "image"], ["gen", "source"]))), [], type);
    assert.deepEqual(codes(withEdges(edge(["split", "image"], ["gen", "refs"]))), [], type);
    assert.deepEqual(codes(withEdges(edge(["split", "images"], ["save", "images"]))), [], type);
    // `images` -> generation refs/source and -> a prompt writer's refs are refused with the batch rule
    assert.deepEqual(codes(withEdges(edge(["split", "images"], ["gen", "refs"]))), ["CAPABILITY_LIMIT_EXCEEDED"], type);
    assert.deepEqual(codes(withEdges(edge(["split", "images"], ["gen", "source"]))), ["EDGE_TYPE_MISMATCH"], type);
    // a split node reads one image: a list, text or a second edge is refused
    assert.deepEqual(codes(workflow([...base, node("other", "image.generate")], [edge(["up", "image"], ["split", "source"]), edge(["other", "image"], ["split", "source"])])), ["PORT_MULTIPLE_EDGES"], type);
    assert.deepEqual(codes(workflow([node("up", "image.generate"), node("split", type)], [edge(["up", "images"], ["split", "source"])])), ["EDGE_TYPE_MISMATCH"], type);
    assert.deepEqual(codes(workflow([node("t", "text.input"), node("split", type)], [edge(["t", "text"], ["split", "source"])])), ["EDGE_TYPE_MISMATCH"], type);
    assert.deepEqual(codes(workflow([node("t", "text.input"), node("split", type)], [edge(["t", "text"], ["split", "prompt"])])), ["EDGE_PORT_UNKNOWN"], type);
    assert.deepEqual(codes(workflow([node("up", "image.generate"), node("split", type)], [edge(["up", "image"], ["split", "refs"])])), ["EDGE_PORT_UNKNOWN"], type);
  }
});

test("the generation batch rule is unchanged: its list still feeds save nodes only", () => {
  const nodes = [node("a", "image.generate"), node("b", "image.generate"), node("save", "image.save"), node("mpw", "mpw.enhance")];
  assert.deepEqual(codes(workflow(nodes, [edge(["a", "images"], ["save", "images"])])), []);
  assert.deepEqual(codes(workflow(nodes, [edge(["a", "images"], ["b", "refs"])])), ["CAPABILITY_LIMIT_EXCEEDED"]);
  assert.deepEqual(codes(workflow(nodes, [edge(["a", "images"], ["mpw", "refs"])])), ["CAPABILITY_LIMIT_EXCEEDED"]);
});

test("a canvas node of either split kind converts to its own type, never to a generation node", () => {
  const graph = {
    nodes: [
      canvasNode("up", "imageNode", { provider: "oauth", model: "m" }),
      canvasNode("layers", "layersNode", { nodeType: "image-layers", maxImages: 8 }),
      // The server stores no renderer: the saved node has only `data.nodeType`.
      canvasNode("seg", undefined, { nodeType: "image-segment" }),
      canvasNode("gen", "imageNode", {}),
      canvasNode("gen2", "imageNode", {}),
      canvasNode("save", "imageSaveNode", { nodeType: "image-save" }),
    ],
    edges: [
      canvasEdge("e1", "up", "layers", "image-out", "source-in"),
      canvasEdge("e2", "up", "seg", "source-right", "target-left"),
      canvasEdge("e3", "layers", "gen", "image-out", "img1"),
      canvasEdge("e4", "seg", "gen2", "image-out", "img2"),
      canvasEdge("e5", "layers", "save", "images-out", "images-in"),
    ],
  };
  const converted = canvasGraphToWorkflow(graph);
  assert.deepEqual(converted.nodes.map((entry) => entry.type), ["image.generate", "image.layers", "image.segment", "image.generate", "image.generate", "image.save"]);
  assert.deepEqual(converted.edges.map((entry) => [entry.from, entry.to]), [
    [{ node: "up", port: "image" }, { node: "layers", port: "source" }],
    // a legacy positional handle into a split node is still its one source
    [{ node: "up", port: "image" }, { node: "seg", port: "source" }],
    [{ node: "layers", port: "image" }, { node: "gen", port: "source" }],
    [{ node: "seg", port: "image" }, { node: "gen2", port: "refs" }],
    [{ node: "layers", port: "images" }, { node: "save", port: "images" }],
  ]);
  assert.deepEqual(validateWorkflow(converted), { ok: true, issues: [] });
});

test("a wrong edge into a split node is refused by a rule instead of being rerouted", () => {
  const into = (sourceType: string, sourceData: Record<string, unknown>, sourceHandle: string, targetHandle: string) => canvasGraphToWorkflow({
    nodes: [canvasNode("s", sourceType, sourceData), canvasNode("layers", "layersNode", { nodeType: "image-layers" })],
    edges: [canvasEdge("e", "s", "layers", sourceHandle, targetHandle)],
  });
  // an element reference (image[]), a generation batch (image[]) and text can not become the one source image
  assert.deepEqual(codes(into("elementReferenceNode", { nodeType: "element-reference" }, "refs", "source-in")), ["EDGE_TYPE_MISMATCH"]);
  assert.deepEqual(codes(into("imageNode", {}, "images-out", "source-in")), ["EDGE_TYPE_MISMATCH"]);
  assert.deepEqual(codes(into("textNode", { nodeType: "text-input" }, "prompt-out", "prompt-in")), ["EDGE_PORT_UNKNOWN"]);
});

test("a second image edge into a split node keeps its edge and is refused as an unknown port", () => {
  const graph = {
    nodes: [canvasNode("a", "imageNode"), canvasNode("b", "imageNode"), canvasNode("layers", "layersNode", { nodeType: "image-layers" })],
    edges: [canvasEdge("e1", "a", "layers", "image-out", "source-in"), canvasEdge("e2", "b", "layers", "image-out", "source-in")],
  };
  const ports = assignInputPorts(graph.nodes, graph.edges.map((entry) => ({ id: entry.id, source: entry.source, target: entry.target, ...entry.data })));
  assert.deepEqual([...ports.values()].map((entry) => entry.port), ["source", "refs"]);
  assert.equal(codes(canvasGraphToWorkflow(graph)).includes("EDGE_PORT_UNKNOWN"), true);
});

test("the workflow converts back to a canvas that keeps the renderer, the node type and the split handles", () => {
  const source = workflow(
    [node("up", "image.generate"), node("layers", "image.layers", { maxImages: 4 }), node("seg", "image.segment"), node("gen", "image.generate"), node("save", "image.save")],
    [edge(["up", "image"], ["layers", "source"]), edge(["up", "image"], ["seg", "source"]), edge(["layers", "image"], ["gen", "source"]), edge(["seg", "images"], ["save", "images"])],
  );
  const canvas = workflowToCanvasGraph(source);
  const byId = new Map(canvas.nodes.map((entry) => [entry.id, entry] as const));
  assert.equal(byId.get("layers")!.type, "layersNode");
  assert.equal((byId.get("layers")!.data as Record<string, unknown>).nodeType, "image-layers");
  assert.equal((byId.get("layers")!.data as Record<string, unknown>).maxImages, 4);
  assert.equal(byId.get("seg")!.type, "segmentNode");
  assert.equal((byId.get("seg")!.data as Record<string, unknown>).nodeType, "image-segment");
  assert.deepEqual(canvas.edges.map((entry) => [entry.data.sourceHandle, entry.data.targetHandle]), [
    ["image-out", "source-in"], ["image-out", "source-in"], ["image-out", "img1"], ["images-out", "images-in"],
  ]);
  // what the server keeps of the canvas (no renderer) converts back to the same workflow
  const stored = { nodes: canvas.nodes.map(({ type: _type, ...rest }) => rest), edges: canvas.edges };
  assert.deepEqual(canvasGraphToWorkflow(stored), source);
});

test("the node kind is read the same way in every layer that classifies canvas nodes", () => {
  const cases: Array<[{ type?: string; data?: Record<string, unknown> }, string]> = [
    [{ type: "layersNode" }, "image.layers"], [{ data: { nodeType: "image-layers" } }, "image.layers"],
    [{ type: "segmentNode" }, "image.segment"], [{ data: { nodeType: "image-segment" } }, "image.segment"],
  ];
  for (const [shape, type] of cases) {
    assert.equal(workflowTypeOfCanvasNode(shape), type);
    assert.equal(splitNodeTypeOfCanvasNode(shape), type);
    assert.equal(workflowRenderer(shape.type, shape.data ?? {}), SPLIT_RENDERERS[type as "image.layers"]);
    assert.equal(workflowNodeKind(shape), type === "image.layers" ? "layers" : "segment");
  }
  // other nodes keep their classification
  assert.equal(splitNodeTypeOfCanvasNode({ type: "imageNode", data: {} }), null);
  assert.equal(workflowRenderer("imageNode", {}), "imageNode");
  assert.equal(workflowRenderer(undefined, { nodeType: "image-save" }), "imageSaveNode");
  assert.equal(workflowRenderer(undefined, { nodeType: "video-generate" }), "videoNode");
  assert.equal(workflowNodeKind({ type: "imageNode", data: {} }), "image");
  assert.equal(workflowTypeOfCanvasNode({ data: {} }), "image.generate");
});

test("the command line never takes a split node for a run target", () => {
  const nodes = [
    { id: "up", type: "imageNode", position: { x: 0, y: 0 }, data: {} },
    { id: "layers", type: "layersNode", position: { x: 0, y: 0 }, data: { nodeType: "image-layers" } },
    { id: "gen", type: "imageNode", position: { x: 0, y: 0 }, data: {} },
  ];
  const edges = [{ id: "e1", source: "up", target: "layers" }, { id: "e2", source: "layers", target: "gen" }];
  // The split node is a boundary like the engine's (runGraph.ts reads generation nodes only): `up` has no generation node taking its
  // result directly, so it is a final image of its own, and the split node is never a target.
  assert.deepEqual(workflowTargets({ nodes, edges }), ["up", "gen"]);
  assert.deepEqual(workflowTargets({ nodes: nodes.slice(0, 2), edges: edges.slice(0, 1) }), ["up"]);
  const session = sessionGraphOfTemplate({ nodes: [{ id: "layers", type: "layersNode", position: { x: 1, y: 2 }, data: { split: { state: "ready" } } }, { id: "seg", type: "segmentNode", data: {} }], edges: [] });
  assert.deepEqual(session.nodes.map((entry) => entry.data.nodeType), ["image-layers", "image-segment"]);
  assert.equal("split" in session.nodes[0]!.data, false);
});

test("the split field is a runtime field: it is not a parameter and not part of the workflow", () => {
  assert.equal(RUNTIME_DATA_FIELDS.has("split"), true);
  const graph = (data: Record<string, unknown>) => ({
    nodes: [canvasNode("up", "imageNode"), canvasNode("layers", "layersNode", { nodeType: "image-layers", maxImages: 6, ...data })],
    edges: [canvasEdge("e1", "up", "layers", "image-out", "source-in")],
  });
  const idle = canvasGraphToWorkflow(graph({}));
  const done = canvasGraphToWorkflow(graph({
    serverNodeId: "layer-stem", imageUrl: "/generated/layer-stem.png",
    split: { engine: "kie-layers", state: "ready", requestId: "r1", source: { filename: "up.png" }, items: [{ filename: "layer-stem.png", url: "/generated/layer-stem.png", role: "base", index: 0 }], pick: { filename: "layer-stem.png" } },
  }));
  assert.deepEqual(idle.nodes[1]!.params, { maxImages: 6 });
  assert.deepEqual(done, idle);
});

test("a template file keeps a split node's settings and nothing of its result", () => {
  const graph = {
    nodes: [
      { id: "up", type: "imageNode", position: { x: 0, y: 0 }, data: { provider: "oauth" } },
      { id: "layers", type: "layersNode", position: { x: 10, y: 0 }, data: {
        layersPrompt: "keep it <bbox>1 2 30 40</bbox>", layersSize: "2K", maxImages: 7, textRecognition: true,
        serverNodeId: "stem", imageUrl: "/generated/stem.png", split: { state: "ready", items: [] }, extra: "dropped",
        // the generic image-node keys the canvas puts on every node: a template never gives them to a split node
        prompt: "not a layer description", model: "gpt-6-luna", size: "1024x1024", provider: "oauth", kind: "prompt", style: "x", n: 3,
      } },
      // only the persisted node type names the kind, as in a stored session
      { id: "seg", position: { x: 20, y: 0 }, data: { nodeType: "image-segment", split: { state: "ready" } } },
      { id: "bad", type: "layersNode", position: { x: 30, y: 0 }, data: { layersPrompt: "<bbox>9 9 1 1</bbox>", layersSize: "8K", maxImages: 1, textRecognition: "yes" } },
    ],
    edges: [{ id: "e1", source: "up", target: "layers", sourceHandle: "image-out", targetHandle: "source-in" }],
  };
  const parsed = parseTemplateFile({ kind: TEMPLATE_FILE_KIND, version: TEMPLATE_FILE_VERSION, name: "split", description: "", tags: [], graph });
  const byId = new Map(parsed.graph.nodes.map((entry) => [entry.id, entry] as const));
  assert.equal(byId.get("layers")!.type, "layersNode");
  assert.deepEqual(byId.get("layers")!.data, { nodeType: "image-layers", layersPrompt: "keep it <bbox>1 2 30 40</bbox>", layersSize: "2K", maxImages: 7, textRecognition: true, status: "idle" });
  assert.equal(byId.get("seg")!.type, "segmentNode");
  assert.deepEqual(byId.get("seg")!.data, { nodeType: "image-segment", status: "idle" });
  // invalid settings are dropped, not carried
  assert.deepEqual(byId.get("bad")!.data, { nodeType: "image-layers", status: "idle" });
  // an export of a stored template goes through the same allowlist
  const exported = buildTemplateFile({ id: "t1", name: "split", description: "", source: "user", tags: [], version: 1, createdAt: 1, updatedAt: 1, graph });
  assert.deepEqual(exported.graph.nodes.find((entry) => entry.id === "layers")!.data, byId.get("layers")!.data);
});

test("the parameter keys the canvas conversion keeps are the keys the catalog declares", () => {
  for (const type of SPLIT_NODE_TYPES) assert.deepEqual([...SPLIT_PARAM_KEYS[type]].sort(), Object.keys(NODE_PARAM_SPECS[type]).sort(), type);
});

test("a graph the app saved passes the strict check: the generic image-node keys on a split node are not parameters", () => {
  // what a reloaded canvas node carries whatever its kind (ui/src/store/storeGraphSave.ts forces prompt, model and size)
  const generic = { prompt: "", model: null, size: null, serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "empty", pendingRequestId: null, referenceImages: [], inputCount: 2 };
  const workflowOf = (layers: Record<string, unknown>) => canvasGraphToWorkflow({
    nodes: [
      canvasNode("up", "imageNode", { prompt: "a harbour", model: "gpt-6-luna", size: "1024x1024" }),
      canvasNode("layers", "layersNode", { ...generic, nodeType: "image-layers", ...layers }),
      canvasNode("seg", "segmentNode", { ...generic, nodeType: "image-segment" }),
    ],
    edges: [canvasEdge("e1", "up", "layers", "image-out", "source-in"), canvasEdge("e2", "up", "seg", "image-out", "source-in")],
  });
  const bare = workflowOf({});
  assert.deepEqual(bare.nodes.filter((entry) => entry.id !== "up").map((entry) => entry.params), [{}, {}]);
  assert.deepEqual(validateAgentWorkflow(bare).issues, []);
  const set = workflowOf({ layersPrompt: "the boats", layersSize: "2K", maxImages: 5, textRecognition: true });
  assert.deepEqual(set.nodes.find((entry) => entry.id === "layers")!.params, { layersPrompt: "the boats", layersSize: "2K", maxImages: 5, textRecognition: true });
  assert.deepEqual(validateAgentWorkflow(set).issues, []);
  // an invalid setting still fails the strict check: only the keys a split node does not declare are left out
  assert.deepEqual(validateAgentWorkflow(workflowOf({ maxImages: 1 })).issues.map((issue) => issue.code), ["PARAM_INVALID"]);
});

test("a result item's preview is a reference, never the image itself", () => {
  for (const ok of ["/generated/layer-1.png", "/generated/segments/" + "a".repeat(64) + "/0.png", "layer-1.png", "thumbs/layer-1.webp"]) assert.equal(isSplitThumbRef(ok), true, ok);
  for (const bad of ["", "data:image/png;base64,AAAA", "DATA:image/png;base64,AAAA", "https://example.com/a.png", "blob:http://x/1", "x".repeat(SPLIT_THUMB_MAX_CHARS + 1), 5, null, undefined]) assert.equal(isSplitThumbRef(bad), false, String(bad).slice(0, 30));
  assert.equal(isSplitThumbRef("x".repeat(SPLIT_THUMB_MAX_CHARS)), true);
});
