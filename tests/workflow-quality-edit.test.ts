import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { z } from "zod";

/**
 * The generator quality edit of `workflow plan --edits` and the MCP plan tool, from the CLI's own checks to the request the engine
 * builds from the saved graph. No provider is called: the engine path stops at the prepared step and its hashes.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-quality-edit-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
config.storage.configDir = DIR;
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { imageRequestParts } = await import("../lib/engine/request/imageBody.ts");
const { prepareNodeStep } = await import("../lib/engine/nodeStepPrepare.ts");
const { computeRequestHash, hashStep } = await import("../lib/engine/plan.ts");
const { pinLane } = await import("../lib/engine/lanePin.ts");
const { canvasGraphToWorkflow } = await import("../shared/workflow/fromCanvas.ts");
const { seedGrokAuth } = await import("./_grokAuthFixture.ts");
const { applyNodeEdits, editableNodes, parseNodeEdits, resolveNodeEdits, sessionGraphOfTemplate } = await import("../bin/lib/workflowGraph.ts");
const { QUALITY_VOCABULARY } = await import("../bin/lib/workflowQualityEdit.ts");
const { MCP_TOOLS } = await import("../bin/lib/mcpServerTools.ts");
type Graph = ReturnType<typeof sessionGraphOfTemplate>;
type Template = Parameters<typeof sessionGraphOfTemplate>[0];

after(() => rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
seedGrokAuth({ configDir: DIR });
const ctx = createTestRuntimeContext({ apiKey: "sk-quality-fixture", kieApiKey: "kie-quality-fixture", falPort: {} as never,
  grokAuthConfigDir: DIR, rootDir: process.cwd(), config: { ...config } });

const API_DRAFT = { version: 1, presetIds: [], insertedPrompts: [], promptMode: "direct", requestOptions: { quality: "low", format: "webp", imageToolModel: "gpt-image-2.5-flare" } };
const TEMPLATE = {
  nodes: [
    { id: "t", type: "textNode", position: { x: 0, y: 0 }, data: { nodeType: "text-input", prompt: "a quiet harbour" } },
    { id: "grok", type: "imageNode", position: { x: 1, y: 0 }, data: { provider: "grok", model: "grok-imagine-image-2.0", size: "grok:3:4:2k", n: 1 } },
    { id: "api", type: "imageNode", position: { x: 2, y: 0 }, data: { provider: "api", model: "gpt-5.5", workflowDraft: API_DRAFT } },
    { id: "agy", type: "imageNode", position: { x: 3, y: 0 }, data: { provider: "agy", model: "nano-banana-2" } },
  ],
  edges: [{ id: "e1", source: "t", target: "grok", sourceHandle: "output", targetHandle: "input" }],
} as unknown as Template;
const opened = sessionGraphOfTemplate(TEMPLATE);
const listed = editableNodes(TEMPLATE, new Map());
const entry = (node: string) => listed.find((candidate) => candidate.node === node)!;
const dataOf = (graph: Graph, id: string) => graph.nodes.find((node) => node.id === id)!.data;
function edited(edits: unknown): Graph {
  const parsed = parseNodeEdits(edits);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const resolved = resolveNodeEdits(listed, parsed.ok ? parsed.edits : []);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  return applyNodeEdits(opened, resolved.ok ? resolved.resolved : []);
}
const failure = (edits: unknown) => {
  const parsed = parseNodeEdits(edits);
  const result = parsed.ok ? resolveNodeEdits(listed, parsed.edits) : parsed;
  return result.ok === false ? { code: result.code, message: result.message } : null;
};

async function planned(graph: Graph, id: string) {
  const workflow = canvasGraphToWorkflow(graph);
  const node = workflow.nodes.find((candidate) => candidate.id === id)!;
  const parts = imageRequestParts({ ctx, workflow, node, sessionData: {}, resultFileOf: () => null, settings: {} as never, sessionId: null,
    references: [], elements: [], parentFromRun: false });
  const body = parts.bodyFor("a quiet harbour", false) as Record<string, unknown>;
  const prepared = await prepareNodeStep(ctx, body as never, { requestId: "req-quality" });
  assert.ok(prepared.ok, JSON.stringify(prepared));
  const hashes = hashStep(prepared.step, id, workflow);
  const lane = pinLane(ctx, { provider: prepared.step.provider, model: prepared.step.model, imageToolModel: prepared.step.imageToolModel });
  return { sent: body.quality, quality: prepared.step.quality, model: prepared.step.model, requestHash: computeRequestHash(hashes.params, hashes.inputs, lane) };
}

test("a node takes the qualities its lane and model take on the server, and no model takes auto", () => {
  assert.deepEqual(QUALITY_VOCABULARY, ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual([entry("grok").editable, entry("grok").current.quality, entry("grok").current.qualities], [["size", "n", "quality"], null, ["low", "medium", "high"]]);
  assert.deepEqual([entry("api").current.quality, entry("api").current.qualities], ["low", ["low", "medium", "high", "xhigh", "max"]]);
  assert.deepEqual([entry("agy").editable, entry("agy").current.qualities], [["size", "n"], null]);
});

test("a value that is no quality, or one the node's model does not take, is refused before anything is made", () => {
  for (const value of ["auto", "ultra", "", 3]) {
    assert.deepEqual(failure([{ node: "grok", set: { quality: value } }]), { code: "WORKFLOW_EDIT_INVALID", message: "quality must be one of: low, medium, high, xhigh, max" });
  }
  assert.deepEqual(failure([{ node: "grok", set: { quality: "xhigh" } }]),
    { code: "WORKFLOW_EDIT_INVALID", message: 'node "grok" takes quality low, medium, high; "xhigh" is not one of them' });
  assert.equal(failure([{ node: "agy", set: { quality: "low" } }])?.code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  assert.equal(failure([{ node: "api", set: { quality: "max" } }]), null);
});

test("only a named quality is written, into the node's saved options, and the rest of them is kept", () => {
  assert.deepEqual(dataOf(edited([{ node: "api", set: { quality: "high" } }]), "api").workflowDraft, { ...API_DRAFT, requestOptions: { ...API_DRAFT.requestOptions, quality: "high" } });
  assert.deepEqual(dataOf(edited([{ node: "grok", set: { quality: "low" } }]), "grok").workflowDraft,
    { version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", requestOptions: { quality: "low" } });
  const sizeOnly = dataOf(edited([{ node: "grok", set: { size: "grok:1:1:1k", n: 4 } }]), "grok");
  assert.deepEqual(sizeOnly, { ...dataOf(opened, "grok"), size: "grok:1:1:1k", n: 4 }, "no draft appears for an edit that names no quality");
});

test("the edited quality is what the engine plans and sends; without it the node plans exactly as before", async () => {
  const before = await planned(opened, "grok");
  assert.deepEqual([before.sent, before.quality, before.model], ["medium", "medium", "grok-imagine-image-2.0"]);
  const low = await planned(edited([{ node: "grok", set: { quality: "low" } }]), "grok");
  assert.deepEqual([low.sent, low.quality, low.model], ["low", "low", "grok-imagine-image-2.0"]);
  assert.notEqual(low.requestHash, before.requestHash);
  assert.equal((await planned(edited([{ node: "t", set: { prompt: "a quiet harbour" } }]), "grok")).requestHash, before.requestHash);
  const api = await planned(edited([{ node: "api", set: { quality: "max" } }]), "api");
  assert.deepEqual([api.sent, api.quality], ["max", "max"]);
});

test("the MCP plan tool and the CLI take the same qualities", () => {
  const plan = z.object(MCP_TOOLS.heituz_workflow_plan.shape);
  for (const value of [...QUALITY_VOCABULARY, "auto", "ultra"]) {
    const edits = [{ node: "kind:generator", set: { quality: value } }];
    const mcp = plan.safeParse({ templateId: "template_8", edits }).success;
    assert.equal(mcp, parseNodeEdits(edits).ok, value);
    assert.equal(mcp, (QUALITY_VOCABULARY as readonly string[]).includes(value), value);
  }
});
