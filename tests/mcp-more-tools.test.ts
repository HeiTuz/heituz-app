import assert from "node:assert/strict";
import { it } from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createImggen2McpServer, runSelf } from "../bin/commands/mcp.ts";

type ToolCase = { readonly name: string; readonly input: Record<string, unknown>; readonly route: string };
const frame = Buffer.from("fixture-frame");

function cases(dir: string): ToolCase[] {
  return [
    { name: "heituz_prompt_build", input: { message: "--cinematic" }, route: "/api/prompt-builder/chat" },
    { name: "heituz_prompt_build", input: { message: "wave", backend: "grok", model: "grok-4.7", language: "ko", refs: [join(dir, "image.png")] }, route: "/api/prompt-builder/chat" },
    { name: "heituz_metadata", input: { file: join(dir, "image.png") }, route: "/api/metadata/read" },
    { name: "heituz_result_prompt", input: { filename: "-image.png" }, route: "/api/history" },
    { name: "heituz_vectorize", input: { source: "-image.png", preset: "flat", colorPrecision: 4, filterSpeckle: 0, cornerThreshold: 90, folderId: "folder", name: "Logo" }, route: "/api/assets/derived" },
    { name: "heituz_video_analyze", input: { file: "clip.mp4" }, route: "/api/video/analyze" },
    { name: "heituz_history_import", input: { file: join(dir, "image.png") }, route: "/api/history/import-local" },
  ];
}

const invalidCases: ReadonlyArray<{ readonly name: string; readonly input: Record<string, unknown> }> = [
  { name: "heituz_prompt_build", input: { message: "x", backend: "auto" } },
  { name: "heituz_prompt_build", input: { message: "x", backend: "api" } },
  { name: "heituz_prompt_build", input: { message: "x", backend: "grok-api" } },
  { name: "heituz_prompt_build", input: { message: " " } },
  { name: "heituz_metadata", input: { file: "x", reveal: true } },
  { name: "heituz_vectorize", input: { source: "x", colorPrecision: 9 } },
  { name: "heituz_vectorize", input: { source: "x", provider: "fal" } },
  { name: "heituz_video_frame", input: { file: "x", out: "x", position: "-1" } },
  { name: "heituz_video_analyze", input: { file: "https://example.org/x.mp4" } },
];

async function fixtureReply(req: IncomingMessage, res: ServerResponse, seen: string[]) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  const raw = bytes.toString("utf8");
  const body = raw && req.headers["content-type"]?.includes("application/json") ? JSON.parse(raw) : {};
  const path = url.pathname;
  if (path !== "/api/health") seen.push(`${req.method} ${path}`);
  if (path === "/api/video/frame") {
    assert.equal(url.searchParams.get("position"), "0.0000001");
    res.setHeader("Content-Type", "image/png");
    res.end(frame);
    return;
  }
  if (path === "/api/assets/derived") {
    assert.equal(url.searchParams.get("kind"), "vector-svg");
    assert.equal(url.searchParams.get("source"), "-image.png");
    assert.equal(url.searchParams.get("filterSpeckle"), "0");
    assert.equal(url.searchParams.get("projectId"), "folder");
  }
  const payload = path === "/api/health" ? { app: "imggen2", version: "fixture" }
    : path === "/api/history" ? { route: path, items: [{ filename: "-image.png", prompt: "Stored prompt", route: path }] }
    : { route: path, body, bytes: bytes.length };
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

async function checkTools(client: Client, dir: string) {
  for (const entry of cases(dir)) {
    const result = await client.callTool({ name: entry.name, arguments: entry.input });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const data = z.record(z.string(), z.unknown()).parse(result.structuredContent);
    assert.equal(data.route, entry.route, entry.name);
    assert.ok(Array.isArray(result.content));
    assert.equal(result.content[0]?.type, "text");
    if (result.content[0]?.type === "text") assert.deepEqual(JSON.parse(result.content[0].text), data);
    if (entry.name === "heituz_prompt_build") {
      const body = z.object({ backend: z.string(), messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1) }).parse(data.body);
      assert.equal(body.backend, entry.input.backend ?? "oauth");
      assert.equal(body.messages[0]?.role, "user");
      assert.match(body.messages[0]?.content ?? "", new RegExp(String(entry.input.message)));
    }
    if (entry.name === "heituz_result_prompt") assert.equal(data.prompt, "Stored prompt");
    if (entry.name === "heituz_history_import") assert.equal(data.bytes, frame.length);
  }
}

it("routes additive MCP tools through real isolated CLI commands and rejects unsafe input before dispatch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-mcp-more-"));
  const seen: string[] = [];
  const fixture = createServer((req, res) => {
    void fixtureReply(req, res, seen).catch((error: unknown) => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const address = fixture.address();
  assert.ok(address && typeof address !== "string");
  const previous = { server: process.env.IMGGEN2_SERVER };
  process.env.IMGGEN2_SERVER = `http://127.0.0.1:${address.port}`;
  const server = createImggen2McpServer(runSelf);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "more-tools-test", version: "1" });
  try {
    await writeFile(join(dir, "image.png"), frame);
    await server.connect(serverSide);
    await client.connect(clientSide);
    await checkTools(client, dir);
    const out = join(dir, "frame.png");
    const extracted = await client.callTool({ name: "heituz_video_frame", arguments: { file: "clip.mp4", out, position: "0.0000001" } });
    assert.notEqual(extracted.isError, true, JSON.stringify(extracted));
    assert.deepEqual(await readFile(out), frame);
    assert.match(z.object({ text: z.string() }).parse(extracted.structuredContent).text, /Frame saved:/);
    const count = seen.length;
    for (const entry of invalidCases) {
      const result = await client.callTool({ name: entry.name, arguments: entry.input });
      assert.equal(result.isError, true, entry.name);
      assert.equal(z.object({ code: z.string() }).parse(result.structuredContent).code, "MCP_PARAMETER_INVALID", JSON.stringify(result));
    }
    assert.equal(seen.length, count, "invalid inputs must not reach the CLI server");
  } finally {
    await client.close();
    await server.close();
    if (previous.server === undefined) delete process.env.IMGGEN2_SERVER; else process.env.IMGGEN2_SERVER = previous.server;
    fixture.closeAllConnections();
    await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
