import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createImggen2McpServer } from "../bin/commands/mcp.ts";

it("delivers original alpha PNG bytes and reports selection, per-file and total omissions through MCP", async () => {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-originals-"));
  const original = await sharp({ create: { width: 640, height: 480, channels: 4, background: { r: 20, g: 40, b: 60, alpha: 0.25 } } }).png().toBuffer();
  const path = join(dir, "original.png");
  await writeFile(path, original);
  await writeFile(join(dir, "large.png"), Buffer.alloc(8 * 1024 * 1024 + 1));
  const answer = JSON.stringify({ files: [{ filename: "original.png", path }, { filename: "large.png", path: join(dir, "large.png") }] });
  const server = createImggen2McpServer(async () => ({ code: 0, stdout: answer, stderr: "" }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "original-test", version: "1" });
  await client.connect(clientSide);
  try {
    const result = await client.callTool({ name: "heituz_result_files", arguments: { id: "run" } });
    assert.ok(Array.isArray(result.content));
    const [text, resource] = result.content;
    assert.equal(text.type, "text");
    assert.equal(resource.type, "resource");
    assert.ok("blob" in resource.resource);
    assert.deepEqual(Buffer.from(resource.resource.blob, "base64"), original);
    assert.equal(resource.resource.mimeType, "image/png");
    assert.deepEqual(JSON.parse(text.text).delivered, [{ filename: "original.png", mimeType: "image/png", byteSize: original.length }]);
    assert.match(JSON.parse(text.text).omitted[0].reason, /byte limit/);
    const limited = await client.callTool({ name: "heituz_result_files", arguments: { id: "run", maxBytes: original.length - 1 } });
    assert.equal(limited.isError, true);
    const selected = await client.callTool({ name: "heituz_result_files", arguments: { id: "run", files: ["absent.png"] } });
    assert.equal(selected.isError, true);
    assert.match(JSON.stringify(selected.content), /not a stored result/);
    const unsafe = await client.callTool({ name: "heituz_result_files", arguments: { id: "run", files: ["../private.png"] } });
    assert.equal(unsafe.isError, true);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
