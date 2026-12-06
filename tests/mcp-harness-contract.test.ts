import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { createImggen2McpServer } from "../bin/commands/mcp.ts";

/**
 * The Threads harness (imggen2-box-pack .../threads/harness: imggen2_workflow_contract.py, threads_imggen2_desktop.py) reads these keys
 * from content[0].text of heituz_workflow_plan and heituz_run_status, and sends these five arguments to heituz_workflow_run.
 * Dropping or renaming one breaks the box without any test failing there. Only identifiers are pinned, never prose.
 */
const PLAN_PATHS = ["ok", "accountsReady", "sessionId", "graphVersion", "targets", "requestId", "planHash", "summary.run",
  "steps[].nodeId", "steps[].nodeType", "steps[].disposition", "steps[].lane.provider", "steps[].lane.model", "steps[].lane.billing",
  "edits[].kind", "edits[].set",
  "references[].elementId", "references[].feedsSteps", "references[].deliveredSteps",
  "references[].images[].path", "references[].images[].sourceSha256", "references[].images[].storedSha256"];
const STATUS_PATHS = ["ok", "requestId", "outcome", "state",
  "steps[].nodeId", "steps[].stepId", "steps[].state", "steps[].reasonCode", "steps[].reason", "steps[].attempts[].reconcilable",
  "files[].path", "files[].refsCount", "files[].prompt", "files[].revisedPrompt"];
const RUN_ARGUMENTS = ["graphVersion", "planHash", "requestId", "sessionId", "targets"];

const lane = { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" };
const planAnswer = {
  ok: true, accountsReady: true, sessionId: "s_1", graphVersion: 3, targets: ["n_gen"], requestId: "wf_1", planHash: "h1",
  summary: { run: 1 }, steps: [{ nodeId: "n_gen", nodeType: "image.generate", disposition: "run", lane }],
  edits: [{ kind: "generator", set: { size: "grok:3:4:2k", n: 1 } }],
  references: [{ elementId: "e1", feedsSteps: 1, deliveredSteps: 1, images: [{ path: "/p.png", sourceSha256: "a", storedSha256: "b" }] }],
};
const statusAnswer = {
  ok: true, requestId: "wf_1", outcome: "in-doubt", state: "unknown",
  steps: [{ nodeId: "n_gen", stepId: "st1", state: "unknown", reasonCode: "X", reason: "r", attempts: [{ reconcilable: true }] }],
  files: [{ path: "/p.png", refsCount: 1, prompt: "p", revisedPrompt: "rp" }],
};

/** Each path is `a.b[].c`: `[]` means every array item must carry the rest. */
function missing(value: unknown, path: string): boolean {
  const [head, ...rest] = path.split(".");
  const key = head!.replace("[]", "");
  const next = (value as Record<string, unknown> | null)?.[key];
  if (next === undefined) return true;
  if (!rest.length) return false;
  const tail = rest.join(".");
  return head!.endsWith("[]") ? !Array.isArray(next) || next.length === 0 || next.some((item) => missing(item, tail)) : missing(next, tail);
}

async function connect(results: Array<{ code: number; stdout: string; stderr?: string }>) {
  const calls: string[][] = [];
  const server = createImggen2McpServer(async (args) => {
    calls.push(args);
    return { stderr: "", ...(results.shift() ?? { code: 0, stdout: "{}" }) };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return { client, calls, close: () => client.close() };
}

/** Same join as the harness (imggen2_mcp.py): every type:"text" item, newline-joined, then json.loads. */
const text = (result: object) => (result as { content: Array<{ type: string; text?: string }> }).content
  .filter((item) => item.type === "text" && typeof item.text === "string").map((item) => item.text).join("\n");

describe("Threads harness MCP contract", () => {
  it("passes the plan and status JSON through the joined content text with every key the harness reads", async () => {
    const plan = JSON.stringify(planAnswer), status = JSON.stringify(statusAnswer);
    const { client, close } = await connect([{ code: 0, stdout: plan }, { code: 0, stdout: status }]);
    try {
      const planned = await client.callTool({ name: "heituz_workflow_plan", arguments: { templateId: "t", title: "x", prompt: "p",
        edits: [{ node: "kind:reference", set: { images: ["/p.png"] } }, { node: "kind:generator", set: { size: "grok:3:4:2k", n: 1 } }] } });
      assert.equal(planned.isError, undefined);
      assert.equal(text(planned), plan);
      const planBody = JSON.parse(text(planned));
      assert.deepEqual(PLAN_PATHS.filter((path) => missing(planBody, path)), []);
      const got = await client.callTool({ name: "heituz_run_status", arguments: { id: "wf_1", wait: 60 } });
      assert.equal(got.isError, undefined);
      assert.equal(text(got), status);
      assert.deepEqual(STATUS_PATHS.filter((path) => missing(JSON.parse(text(got)), path)), []);
    } finally { await close(); }
  });

  it("accepts exactly the five workflow_run arguments the harness sends and runs them as one CLI call", async () => {
    const runAnswer = JSON.stringify({ ok: true, requestId: "wf_1" });
    const { client, calls, close } = await connect([{ code: 0, stdout: runAnswer }]);
    try {
      const { tools } = await client.listTools();
      const run = tools.find((tool) => tool.name === "heituz_workflow_run")!;
      for (const key of RUN_ARGUMENTS) assert.ok(key in (run.inputSchema.properties ?? {}), key);
      assert.deepEqual([...(run.inputSchema.required ?? [])].sort(), RUN_ARGUMENTS);
      const result = await client.callTool({ name: "heituz_workflow_run", arguments: { sessionId: "s_1", graphVersion: 3, targets: ["n_gen"], requestId: "wf_1", planHash: "h1" } });
      assert.equal(result.isError, undefined);
      assert.equal(text(result), runAnswer);
      assert.deepEqual(calls, [["workflow", "run", "--json", "--session", "s_1", "--graph-version", "3", "--target", "n_gen", "--request-id", "wf_1", "--plan-hash", "h1"]]);
    } finally { await close(); }
  });

  it("keeps a refused run an isError tool result whose text still carries the code", async () => {
    const refusal = JSON.stringify({ ok: false, code: "PLAN_CHANGED", error: { code: "PLAN_CHANGED" } });
    const { client, close } = await connect([{ code: 1, stdout: refusal }]);
    try {
      const result = await client.callTool({ name: "heituz_workflow_run", arguments: { sessionId: "s_1", graphVersion: 3, targets: ["n_gen"], requestId: "wf_1", planHash: "h1" } });
      assert.equal(result.isError, true);
      assert.equal(JSON.parse(text(result)).code, "PLAN_CHANGED");
      assert.equal(JSON.parse(text(result)).error.code, "PLAN_CHANGED");
    } finally { await close(); }
  });

  it("answers the harness's initialize with protocol 2024-11-05", async () => {
    const server = createImggen2McpServer(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const reply = new Promise<JSONRPCMessage>((resolve) => { clientSide.onmessage = resolve; });
    await clientSide.start();
    await clientSide.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "threads-daily", version: "1.0" } } });
    const message = await reply as { result?: { protocolVersion?: string; capabilities?: { tools?: unknown } } };
    assert.equal(message.result?.protocolVersion, "2024-11-05");
    assert.ok(message.result?.capabilities?.tools);
    await clientSide.close();
  });
});
