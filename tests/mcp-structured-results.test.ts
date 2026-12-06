import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createImggen2McpServer } from "../bin/commands/mcp.ts";

async function checkEnvelopes(client: Client) {
  const { tools } = await client.listTools();
  for (const tool of tools) assert.equal(tool.outputSchema, undefined, tool.name);
  const generated = await client.callTool({ name: "heituz_generate", arguments: { prompt: "fixture" } });
  assert.deepEqual(generated.content, [{ type: "text", text: '{ "ok": true, "requestId": "req", "unicode": "\\uD55C", "n": 1e2 }' }]);
  assert.deepEqual(generated.structuredContent, { ok: true, requestId: "req", unicode: "한", n: 100 });
  const failed = await client.callTool({ name: "heituz_models", arguments: {} });
  assert.equal(failed.isError, true);
  assert.deepEqual(failed.structuredContent, { ok: false, code: "AUTH_REQUIRED", message: "login", requestId: "req", details: { lane: "grok" }, exitCode: 4, retry: "fix-setup" });
  assert.deepEqual(failed.content, [{ type: "text", text: '{ "ok":false,"code":"AUTH_REQUIRED","message":"login","requestId":"req","details":{"lane":"grok"}}' }]);
  const plain = await client.callTool({ name: "heituz_status", arguments: {} });
  assert.deepEqual(plain.content, [{ type: "text", text: "server not running" }]);
  assert.deepEqual(plain.structuredContent, { text: "server not running", ok: false, code: "REQUEST_FAILED", message: "server not running", exitCode: 3, retry: "fix-setup" });
}

async function checkRunDetails(client: Client, files: Array<{ filename: string; path: string | null }>, status: string) {
  const shown = CallToolResultSchema.parse(await client.callTool({ name: "heituz_run_status", arguments: { id: "r1", thumbnails: true } }));
  assert.ok(Array.isArray(shown.content));
  assert.deepEqual(shown.content[0], { type: "text", text: status });
  assert.deepEqual(shown.structuredContent?.files, files);
  assert.equal(shown.structuredContent?.mpwPrompt, "first");
  assert.deepEqual(shown.structuredContent?.nodeResults, [
    { nodeId: "image", files: [{ filename: "small.png", nodeId: "image" }] }, { nodeId: "mpw0", files: [] }, { nodeId: "mpw1", files: [] },
  ]);
  assert.deepEqual(shown.structuredContent?.mpwOutputs, [{ nodeId: "mpw0", text: "first" }, { nodeId: "mpw1", text: "second" }]);
  assert.deepEqual(shown.structuredContent?.previews, [
    { ...files[0], status: "omitted", reason: "unreadable_or_unsupported" },
    { ...files[1], status: "delivered", contentIndex: 1, mimeType: "image/jpeg" },
    { ...files[2], status: "omitted", reason: "path_unavailable" },
  ]);
  assert.equal(shown.content[1].type, "image");
}

async function checkDeliveryAndErrors(client: Client) {
  const original = await client.callTool({ name: "heituz_result_files", arguments: { id: "r1" } });
  assert.ok(Array.isArray(original.content));
  assert.equal(original.content[0].type, "text");
  assert.deepEqual(original.structuredContent, JSON.parse(original.content[0].text));
  const omitted = CallToolResultSchema.parse(await client.callTool({ name: "heituz_result_files", arguments: { id: "r1", files: ["absent.png"] } }));
  assert.equal(omitted.isError, true);
  assert.equal(omitted.structuredContent?.ok, false);
  assert.equal(omitted.structuredContent?.code, "REQUEST_FAILED");
  assert.equal(typeof omitted.structuredContent?.message, "string");
  for (const { request, code } of [
    { request: { name: "heituz_generate", arguments: { prompt: "" } }, code: "MCP_PARAMETER_INVALID" },
    { request: { name: "no_such_tool", arguments: {} }, code: "MCP_PARAMETER_INVALID" },
    { request: { name: "heituz_models", arguments: {} }, code: "REQUEST_FAILED" },
  ]) {
    const error = CallToolResultSchema.parse(await client.callTool(request));
    assert.equal(error.isError, true);
    assert.equal(error.structuredContent?.ok, false);
    assert.equal(error.structuredContent?.code, code, JSON.stringify(error));
    assert.equal(typeof error.structuredContent?.message, "string");
  }
}

it("preserves legacy MCP bytes while delivering schema-backed objects, errors and file provenance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-structured-"));
  const path = join(dir, "small.png");
  await sharp({ create: { width: 8, height: 4, channels: 3, background: "#123456" } }).png().toFile(path);
  const files = [{ filename: "gone.png", path: join(dir, "gone.png") }, { filename: "small.png", path },
    { filename: "remote.png", path: null }];
  const status = JSON.stringify({ ok: true, runId: "r1", files, mpwPrompt: "first" });
  const replies = [
    { code: 0, stdout: ' { "ok": true, "requestId": "req", "unicode": "\\uD55C", "n": 1e2 } \n' },
    { code: 4, stdout: ' { "ok":false,"code":"AUTH_REQUIRED","message":"login","requestId":"req","details":{"lane":"grok"}}\n' },
    { code: 3, stdout: "", stderr: "server not running\n" },
    { code: 0, stdout: status },
    { code: 0, stdout: JSON.stringify({ run: { steps: [
      { nodeId: "image", nodeType: "image.generate", attempts: [{ state: "succeeded", results: [{ filename: "small.png", nodeId: "image" }] }] },
      ...["first", "second"].map((text, index) => ({ nodeId: `mpw${index}`, nodeType: "mpw.enhance", resultText: text, attempts: [] })),
    ] } }) },
    { code: 0, stdout: JSON.stringify({ files: [files[1]] }) },
    { code: 0, stdout: JSON.stringify({ files: [] }) },
  ];
  const server = createImggen2McpServer(async () => {
    const result = replies.shift();
    if (!result) throw new Error("runner failed");
    return { stderr: "", ...result };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "structured-test", version: "1" });
  await client.connect(clientSide);
  try {
    await checkEnvelopes(client);
    await checkRunDetails(client, files, status);
    await checkDeliveryAndErrors(client);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
