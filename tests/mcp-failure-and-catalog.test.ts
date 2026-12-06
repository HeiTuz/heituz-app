import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createImggen2McpServer } from "../bin/commands/mcp.ts";
import { stepCause } from "../bin/lib/mcpFailure.ts";
import { MCP_CONTRACT_VERSION } from "../bin/lib/mcpServerTools.ts";
import { nodeCatalog } from "../shared/workflow/catalog.ts";
import { WORKFLOW_NODE_TYPES } from "../shared/workflow/nodeTypes.ts";
import { AGENT_WORKFLOW_ISSUE_CODES, validateAgentWorkflow } from "../shared/workflow/parameters.ts";
import { validateWorkflow } from "../shared/workflow/validate.ts";

async function connect(replies: Array<{ code: number; stdout?: string; stderr?: string }>) {
  const calls: string[][] = [];
  const server = createImggen2McpServer(async (args) => {
    calls.push(args);
    const reply = replies.shift();
    if (!reply) throw new Error("runner failed");
    return { stdout: "", stderr: "", ...reply };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "failure-test", version: "1" });
  await client.connect(clientSide);
  return { client, calls, close: () => client.close() };
}

const sc = (result: object) => ((result as { structuredContent?: unknown }).structuredContent ?? {}) as Record<string, unknown>;

const failedRun = (steps: unknown[], outcome = "failed", state = "failed") =>
  JSON.stringify({ ok: false, outcome, requestId: "wf_1", runId: "run_1", state, steps, files: [] });

describe("MCP contract 14: a failed call says why and whether to send it again", () => {
  it("is contract 16", () => assert.equal(MCP_CONTRACT_VERSION, 16));

  it("passes spendCap to the CLI as --spend-cap for generate, async generate and edit", async () => {
    const { client, calls, close } = await connect([]);
    try {
      await client.callTool({ name: "heituz_generate", arguments: { prompt: "x", provider: "fal", spendCap: 8 } });
      await client.callTool({ name: "heituz_generate", arguments: { prompt: "x", async: true, spendCap: 0 } });
      await client.callTool({ name: "heituz_edit", arguments: { file: "/abs/a.png", prompt: "x", spendCap: 3 } });
      await client.callTool({ name: "heituz_generate", arguments: { prompt: "x" } });
      assert.deepEqual(calls.map((call) => call.includes("--spend-cap") ? call[call.indexOf("--spend-cap") + 1] : null), ["8", "0", "3", null]);
    } finally { await close(); }
  });

  it("reports the failed step's reason code and an input-fix verdict for run_status, keeping the text as the CLI wrote it", async () => {
    const text = failedRun([{ nodeId: "gen", nodeType: "image.generate", state: "failed", reasonCode: "SAFETY_REFUSAL", reason: "the prompt was refused" }]);
    const { client, close } = await connect([{ code: 1, stdout: text }, { code: 0, stdout: JSON.stringify({ run: { steps: [] } }) }]);
    try {
      const result = await client.callTool({ name: "heituz_run_status", arguments: { id: "wf_1" } });
      assert.equal(result.isError, true);
      assert.deepEqual((result.content as Array<{ text: string }>)[0], { type: "text", text });
      assert.deepEqual([sc(result).code, sc(result).message, sc(result).exitCode, sc(result).retry],
        ["SAFETY_REFUSAL", "the prompt was refused", 1, "fix-input"]);
    } finally { await close(); }
  });

  it("tells an unknown outcome apart from a definite failure", async () => {
    const doubt = failedRun([{ nodeId: "gen", nodeType: "image.generate", state: "unknown", reasonCode: "PROVIDER_TIMEOUT", reason: "no answer" }], "in-doubt", "unknown");
    const plain = failedRun([{ nodeId: "gen", nodeType: "image.generate", state: "failed", reasonCode: "PROVIDER_ERROR", reason: "upstream error" }]);
    const none = failedRun([]);
    const { client, close } = await connect([
      { code: 9, stdout: doubt }, { code: 0, stdout: JSON.stringify({ run: { steps: [] } }) },
      { code: 1, stdout: plain }, { code: 0, stdout: JSON.stringify({ run: { steps: [] } }) },
      { code: 1, stdout: none }, { code: 0, stdout: JSON.stringify({ run: { steps: [] } }) },
    ]);
    try {
      const seen: unknown[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await client.callTool({ name: "heituz_run_status", arguments: { id: "wf_1" } });
        seen.push([sc(result).code, sc(result).retry]);
      }
      assert.deepEqual(seen, [["PROVIDER_TIMEOUT", "in-doubt"], ["PROVIDER_ERROR", "safe"], ["REQUEST_FAILED", "safe"]]);
    } finally { await close(); }
  });

  it("treats a sending tool's failure without a ledger verdict as in doubt, and a usage error as a fix for the input", async () => {
    const { client, close } = await connect([{ code: 1, stdout: "", stderr: "boom" }, { code: 2, stdout: JSON.stringify({ ok: false, code: "CREDIT_SPEND_CAP_REQUIRED", message: "ask" }) }]);
    try {
      const unclear = await client.callTool({ name: "heituz_generate", arguments: { prompt: "x" } });
      assert.deepEqual([sc(unclear).code, sc(unclear).retry], ["REQUEST_FAILED", "in-doubt"]);
      const refused = await client.callTool({ name: "heituz_generate", arguments: { prompt: "x", provider: "fal" } });
      assert.deepEqual([sc(refused).code, sc(refused).retry], ["CREDIT_SPEND_CAP_REQUIRED", "fix-input"]);
    } finally { await close(); }
  });

  it("treats a data-writing tool's unclear failure as in doubt too, so an import or session is not duplicated", async () => {
    const { client, close } = await connect([{ code: 1, stdout: "", stderr: "boom" }]);
    try {
      const result = await client.callTool({ name: "heituz_history_import", arguments: { file: "/x" } });
      assert.equal(sc(result).retry, "in-doubt");
    } finally { await close(); }
  });

  it("sends async generate as --detach and refuses outDir with it before running anything", async () => {
    const { client, calls, close } = await connect([]);
    try {
      await client.callTool({ name: "heituz_generate", arguments: { prompt: "x", async: true } });
      assert.ok(calls[0]!.includes("--detach"));
      const refused = await client.callTool({ name: "heituz_generate", arguments: { prompt: "x", async: true, outDir: "/abs" } });
      assert.equal(calls.length, 1);
      assert.equal(refused.isError, true);
      assert.deepEqual([sc(refused).code, sc(refused).retry], ["INVALID_ARGUMENT", "fix-input"]);
    } finally { await close(); }
  });

  it("no longer offers the removed tools or any output schema", async () => {
    const { client, close } = await connect([]);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name);
      for (const gone of ["heituz_generate_submit", "heituz_graph_run", "heituz_prompt_import_json", "heituz_prompt_import_preview", "heituz_prompt_import_folder"])
        assert.ok(!names.includes(gone), gone);
      assert.ok(names.length > 0 && names.every((name) => name.startsWith("heituz_")), "every tool carries the heituz_ prefix");
      for (const tool of tools) assert.equal(tool.outputSchema, undefined, tool.name);
    } finally { await close(); }
  });
});

describe("the node catalog an agent authors from cannot drift from the validator", () => {
  const catalog = nodeCatalog();

  it("describes every node type in one line", () => {
    assert.deepEqual(catalog.types.map((entry) => entry.type), [...WORKFLOW_NODE_TYPES]);
    for (const entry of catalog.types) assert.ok(entry.summary.trim().length > 0, entry.type);
    for (const entry of catalog.types.filter((item) => item.execution === "app-only")) {
      assert.match(entry.summary, /app|App/, `${entry.type} says it is app-only`);
    }
  });

  it("names only issue codes the validator can report, once per rule id", () => {
    const codes = new Set<string>(AGENT_WORKFLOW_ISSUE_CODES);
    assert.ok(catalog.rules.length > 0);
    assert.equal(new Set(catalog.rules.map((rule) => rule.id)).size, catalog.rules.length);
    for (const rule of catalog.rules) assert.ok(codes.has(rule.code), `${rule.id}: ${rule.code}`);
  });

  it("ships three examples that pass validation as written and use only listed parameters", () => {
    assert.equal(catalog.examples.length, 3);
    for (const example of catalog.examples) {
      assert.deepEqual(validateAgentWorkflow(example.workflow), { ok: true, issues: [] }, example.id);
      assert.equal(validateWorkflow(example.workflow).ok, true, example.id);
    }
  });

  it("makes the rules an agent trips over reachable: breaking the shipped example reports the rule's code", () => {
    const example = catalog.examples.find((entry) => entry.id === "generate-then-grok-video")!;
    const broken = (mutate: (doc: { nodes: Array<{ params: Record<string, unknown> }>; edges: Array<{ from: { node: string; port: string }; to: { node: string; port: string }; index: number }> }) => void) => {
      const doc = structuredClone(example.workflow) as unknown as Parameters<typeof mutate>[0];
      mutate(doc);
      return validateAgentWorkflow(doc).issues.map((issue) => issue.code);
    };
    const byId = new Map<string, string>(catalog.rules.map((rule) => [rule.id, rule.code]));
    const expect = (id: string, codes: string[]) => assert.ok(codes.includes(byId.get(id)!), `${id} -> ${byId.get(id)} in ${codes.join(",")}`);
    expect("known-params-only", broken((doc) => { doc.nodes[1]!.params.surprise = 1; }));
    expect("list-port-indexes", broken((doc) => { doc.edges[1]!.index = 3; }));
    expect("one-edge-per-single-port", broken((doc) => { doc.edges.push({ ...doc.edges[0]! }); }));
    expect("batch-feeds-save-only", broken((doc) => { doc.edges[1]!.from.port = "images"; }));
    expect("no-cycles", broken((doc) => { doc.edges.push({ from: { node: "video", port: "video" }, to: { node: "gen", port: "refs" }, index: 0 }); }));
    expect("video-image-combos", broken((doc) => { doc.nodes[2]!.params.videoResolution = "1080p"; doc.nodes[2]!.params.videoImageRole = "reference"; }));
  });
});

it("names the failed step's code, not an earlier success's note code", () => {
  const steps = [
    { state: "succeeded", reasonCode: "RESULT_PARTIAL", reason: null },
    { state: "failed", reasonCode: "CLOUD_CONSENT_REQUIRED", reason: "consent" },
    { state: "skipped", reasonCode: "UPSTREAM_FAILED", reason: null },
  ];
  assert.deepEqual(stepCause({ steps }), { code: "CLOUD_CONSENT_REQUIRED", reason: "consent" });
});
