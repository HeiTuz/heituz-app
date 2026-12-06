import test from "node:test";
import assert from "node:assert/strict";
import { NODE_TYPE_REGISTRY, WORKFLOW_NODE_TYPES, workflowTypeOfCanvasNode } from "../shared/workflow/nodeTypes.ts";
import { PORT_TYPES, canConnectPortTypes } from "../shared/workflow/ports.ts";
import { WORKFLOW_SCHEMA_ID, WorkflowSchema, type Workflow } from "../shared/workflow/schema.ts";
import { validateWorkflow, type WorkflowIssueCode } from "../shared/workflow/validate.ts";
import { referenceLimitCheck } from "../shared/capability/select.ts";
import type { ModelCapability } from "../shared/capability/schema.ts";
import { NODE_PORT_BINDINGS } from "../ui/src/lib/nodePortCatalog.ts";

const node = (id: string, type: string, params: Record<string, unknown> = {}) =>
  ({ id, type, typeVersion: 1, params, ui: { x: 0, y: 0 } });
const edge = (from: [string, string], to: [string, string], index = 0) =>
  ({ from: { node: from[0], port: from[1] }, to: { node: to[0], port: to[1] }, index });
const workflow = (nodes: Workflow["nodes"], edges: Workflow["edges"], exposed: Workflow["exposed"] = []): Workflow =>
  ({ schema: WORKFLOW_SCHEMA_ID, nodes, edges, exposed });
const codes = (input: unknown, options?: Parameters<typeof validateWorkflow>[1]): WorkflowIssueCode[] =>
  validateWorkflow(input, options).issues.map((issue) => issue.code);

const basic = () => workflow(
  [node("text", "text.input"), node("mpw", "mpw.enhance"), node("gen", "image.generate"), node("ref", "image.generate")],
  [edge(["text", "text"], ["mpw", "prompt"]), edge(["mpw", "text"], ["gen", "prompt"]), edge(["ref", "image"], ["gen", "refs"])],
);

test("the schema names the contract and the port types", () => {
  assert.equal(WORKFLOW_SCHEMA_ID, "imggen2.workflow/1");
  assert.deepEqual([...PORT_TYPES], ["text", "image", "image[]", "video"]);
  assert.ok(WorkflowSchema.safeParse(basic()).success);
});

test("a well-formed workflow validates", () => {
  assert.deepEqual(validateWorkflow(basic()), { ok: true, issues: [] });
});

test("port types: image may feed image[], nothing else crosses", () => {
  assert.equal(canConnectPortTypes("image", "image[]"), true);
  assert.equal(canConnectPortTypes("image[]", "image"), false);
  assert.equal(canConnectPortTypes("text", "image"), false);
  assert.equal(canConnectPortTypes("image", "text"), false);
});

test("schema violations are reported, not thrown", () => {
  const onlySchemaIssues = (input: unknown) => {
    const found = codes(input);
    return found.length > 0 && found.every((code) => code === "SCHEMA_INVALID");
  };
  assert.ok(onlySchemaIssues(null));
  assert.ok(onlySchemaIssues({ ...basic(), schema: "imggen2.workflow/2" }));
  assert.ok(onlySchemaIssues({ ...basic(), nodes: [{ id: "a" }] }));
  assert.ok(onlySchemaIssues({ ...basic(), edges: [{ ...edge(["a", "x"], ["b", "y"]), index: -1 }] }));
  assert.match(validateWorkflow({ ...basic(), schema: "imggen2.workflow/2" }).issues[0]!.message, /schema/);
});

test("node problems: duplicate id, unknown type, newer version", () => {
  assert.ok(codes(workflow([node("a", "text.input"), node("a", "text.input")], [])).includes("NODE_ID_DUPLICATE"));
  assert.ok(codes(workflow([node("a", "video.upscale")], [])).includes("NODE_TYPE_UNKNOWN"));
  assert.ok(codes(workflow([{ ...node("a", "text.input"), typeVersion: 2 }], [])).includes("NODE_TYPE_VERSION_UNSUPPORTED"));
});

test("edge problems: missing node, unknown port, type mismatch, self loop", () => {
  const nodes = [node("t", "text.input"), node("g", "image.generate"), node("h", "image.generate")];
  assert.ok(codes(workflow(nodes, [edge(["t", "text"], ["nowhere", "prompt"])])).includes("EDGE_NODE_MISSING"));
  assert.ok(codes(workflow(nodes, [edge(["t", "image"], ["g", "prompt"])])).includes("EDGE_PORT_UNKNOWN"));
  assert.ok(codes(workflow(nodes, [edge(["t", "text"], ["g", "style"])])).includes("EDGE_PORT_UNKNOWN"));
  assert.ok(codes(workflow(nodes, [edge(["t", "text"], ["g", "source"])])).includes("EDGE_TYPE_MISMATCH"));
  assert.ok(codes(workflow(nodes, [edge(["h", "image"], ["g", "prompt"])])).includes("EDGE_TYPE_MISMATCH"));
  assert.ok(codes(workflow(nodes, [edge(["g", "image"], ["g", "source"])])).includes("EDGE_SELF_LOOP"));
});

test("an element's image[] output cannot be the single edit source, but can be refs", () => {
  const nodes = [node("e", "element.reference"), node("g", "image.generate")];
  assert.ok(codes(workflow(nodes, [edge(["e", "refs"], ["g", "source"])])).includes("EDGE_TYPE_MISMATCH"));
  assert.deepEqual(codes(workflow(nodes, [edge(["e", "refs"], ["g", "refs"])])), []);
  assert.deepEqual(codes(workflow(nodes, [edge(["e", "notes"], ["g", "prompt"])])), []);
});

test("a single-input port takes one edge", () => {
  const nodes = [node("a", "image.generate"), node("b", "image.generate"), node("c", "image.generate")];
  assert.ok(codes(workflow(nodes, [edge(["a", "image"], ["c", "source"]), edge(["b", "image"], ["c", "source"])])).includes("PORT_MULTIPLE_EDGES"));
  assert.ok(codes(workflow([node("t", "text.input"), node("u", "text.input"), node("g", "image.generate")],
    [edge(["t", "text"], ["g", "prompt"]), edge(["u", "text"], ["g", "prompt"])])).includes("PORT_MULTIPLE_EDGES"));
});

test("refs collect any number of edges with indexes 0..n-1", () => {
  const nodes = [node("a", "image.generate"), node("b", "image.generate"), node("c", "image.generate"), node("t", "image.generate")];
  const refs = (i: number, j: number) => workflow(nodes, [edge(["a", "image"], ["t", "refs"], i), edge(["b", "image"], ["t", "refs"], j)]);
  assert.deepEqual(codes(refs(0, 1)), []);
  assert.deepEqual(codes(refs(1, 0)), []);
  assert.ok(codes(refs(0, 2)).includes("EDGE_INDEX_INVALID"));
  assert.ok(codes(refs(0, 0)).includes("EDGE_INDEX_INVALID"));
});

test("cycles are rejected", () => {
  const nodes = [node("a", "image.generate"), node("b", "image.generate"), node("c", "image.generate")];
  const chain = [edge(["a", "image"], ["b", "source"]), edge(["b", "image"], ["c", "source"])];
  assert.deepEqual(codes(workflow(nodes, chain)), []);
  assert.ok(codes(workflow(nodes, [...chain, edge(["c", "image"], ["a", "source"])])).includes("GRAPH_CYCLE"));
  assert.ok(codes(workflow(nodes.slice(0, 2), [edge(["a", "image"], ["b", "source"]), edge(["b", "image"], ["a", "refs"])])).includes("GRAPH_CYCLE"));
});

test("exposed parameters need a unique key and an existing node", () => {
  const base = basic();
  assert.deepEqual(codes({ ...base, exposed: [{ key: "prompt", node: "text", param: "prompt" }] }), []);
  assert.ok(codes({ ...base, exposed: [{ key: "k", node: "text", param: "p" }, { key: "k", node: "gen", param: "p" }] }).includes("EXPOSED_KEY_DUPLICATE"));
  assert.ok(codes({ ...base, exposed: [{ key: "k", node: "ghost", param: "p" }] }).includes("EXPOSED_NODE_MISSING"));
});

function capability(over: Partial<ModelCapability["referenceLimits"]>, edit = true): ModelCapability {
  return {
    lane: "x", model: "m", renderer: null, kind: "image", billing: "dev", supportsReconcile: false, supportsCancel: false,
    operations: { generate: true, edit, mask: false, streaming: false },
    referenceLimits: { image: 2, edit: 3, video: 0, ...over },
    outputSize: "unverified", options: { fields: [], sizeContract: "unverified-output" },
    // A lane-level spec for a model that picks no ratio, tier, quality, seed, format or mask (the values this hook does not read).
    controls: { ratios: null, tiers: null, qualities: null, seed: false, formats: null, mask: "none",
      referenceLimits: { image: 2, edit: 3, video: 0, ...over }, promptMaxChars: null, advanced: [] },
  };
}

test("the capability hook limits references, counting the edit source against the edit limit", () => {
  const nodes = [node("a", "image.generate"), node("b", "image.generate"), node("c", "image.generate"), node("t", "image.generate", { provider: "x", model: "m" })];
  const into = (port: "source" | "refs", from: string, index = 0) => edge([from, "image"], ["t", port], index);
  const check = (cap: ModelCapability) => ({ capabilityCheck: referenceLimitCheck((n) => (n.id === "t" ? cap : undefined)) });

  // no source: image limit 2
  assert.deepEqual(codes(workflow(nodes, [into("refs", "a", 0), into("refs", "b", 1)]), check(capability({}))), []);
  assert.ok(codes(workflow(nodes, [into("refs", "a", 0), into("refs", "b", 1), into("refs", "c", 2)]), check(capability({}))).includes("CAPABILITY_LIMIT_EXCEEDED"));
  // with a source: edit limit 3 leaves two refs
  assert.deepEqual(codes(workflow(nodes, [into("source", "a"), into("refs", "b", 0), into("refs", "c", 1)]), check(capability({}))), []);
  assert.ok(codes(workflow(nodes, [into("source", "a"), into("refs", "b", 0), into("refs", "c", 1)]), check(capability({ edit: 2 }))).includes("CAPABILITY_LIMIT_EXCEEDED"));
  // a lane that cannot edit refuses a source
  assert.ok(codes(workflow(nodes, [into("source", "a")]), check(capability({ edit: 0 }, false))).includes("CAPABILITY_LIMIT_EXCEEDED"));
  // unresolved capability is not this hook's business
  assert.deepEqual(codes(workflow(nodes, [into("refs", "a", 0), into("refs", "b", 1), into("refs", "c", 2)]), { capabilityCheck: referenceLimitCheck(() => undefined) }), []);
});

test("every renderer and port handle of the node canvas maps to the registry", () => {
  const renderers = new Set(Object.values(NODE_TYPE_REGISTRY).map((spec) => spec.renderer));
  // Every renderer, the two split nodes' included, has its handles in the port catalog.
  const canvasNodeTypes = new Set(NODE_PORT_BINDINGS.map((binding) => binding.nodeType));
  assert.deepEqual([...canvasNodeTypes].sort(), [...renderers].sort());
  assert.equal(WORKFLOW_NODE_TYPES.length, renderers.size);

  const typeOf = { imageNode: "image.generate", textNode: "text.input", mpwNode: "mpw.enhance", elementReferenceNode: "element.reference", imageSaveNode: "image.save", textSaveNode: "text.save", videoNode: "video.generate", falVideoNode: "video.fal", layersNode: "image.layers", segmentNode: "image.segment", pickNode: "image.pick" } as const;
  for (const binding of NODE_PORT_BINDINGS) {
    const spec = NODE_TYPE_REGISTRY[typeOf[binding.nodeType]];
    if (binding.direction === "input") {
      // The four image handles are one logical input; they land on source/refs, prompt-in on prompt.
      const named = { "prompt-in": "prompt", "source-in": "source", "refs-in": "refs", "images-in": "images" }[binding.flowHandleId];
      assert.ok(named ? named in spec.inputs : "source" in spec.inputs && "refs" in spec.inputs, binding.flowHandleId);
    } else {
      assert.ok(binding.flowHandleId === "video-out" ? "video" in spec.outputs : binding.flowHandleId === "images-out" ? "images" in spec.outputs : binding.flowHandleId === "prompt-out" ? "text" in spec.outputs
        : binding.nodeType === "elementReferenceNode" ? binding.flowHandleId in spec.outputs : "image" in spec.outputs, binding.flowHandleId);
    }
  }
});

test("canvas nodes resolve to registry types with the same precedence as workflowRenderer", () => {
  assert.equal(workflowTypeOfCanvasNode({ type: "imageNode", data: {} }), "image.generate");
  assert.equal(workflowTypeOfCanvasNode({ data: {} }), "image.generate");
  assert.equal(workflowTypeOfCanvasNode({ type: "textNode" }), "text.input");
  assert.equal(workflowTypeOfCanvasNode({ data: { nodeType: "text-input" } }), "text.input");
  assert.equal(workflowTypeOfCanvasNode({ data: { kind: "prompt" } }), "text.input");
  assert.equal(workflowTypeOfCanvasNode({ type: "mpwNode" }), "mpw.enhance");
  assert.equal(workflowTypeOfCanvasNode({ data: { nodeType: "mpw" } }), "mpw.enhance");
  assert.equal(workflowTypeOfCanvasNode({ data: { nodeType: "element-reference" } }), "element.reference");
  assert.equal(workflowTypeOfCanvasNode({ type: "elementReferenceNode" }), "element.reference");
  assert.equal(workflowTypeOfCanvasNode({ type: "videoNode" }), "video.generate");
  assert.equal(workflowTypeOfCanvasNode({ data: { nodeType: "video-generate" } }), "video.generate");
  assert.equal(workflowTypeOfCanvasNode({ type: "layersNode" }), "image.layers");
  assert.equal(workflowTypeOfCanvasNode({ data: { nodeType: "image-layers" } }), "image.layers");
  assert.equal(workflowTypeOfCanvasNode({ type: "segmentNode" }), "image.segment");
  assert.equal(workflowTypeOfCanvasNode({ data: { nodeType: "image-segment" } }), "image.segment");
});
