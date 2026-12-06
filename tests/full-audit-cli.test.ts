import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Workflow } from "../shared/workflow/schema.ts";
import { workflowToCanvasGraph } from "../shared/workflow/toCanvas.ts";
import { callTool } from "../bin/lib/mcpServerTools.ts";
import { runSelf } from "../bin/commands/mcp.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=", "base64");
const node = (id: string, type: Workflow["nodes"][number]["type"], params = {}) => ({
  id, type, typeVersion: 1, params, ui: { x: 0, y: 0 },
});
const graph = (type: "element.reference" | "image.generate", port: string, params = {}): Workflow => ({
  schema: "imggen2.workflow/1", exposed: [], nodes: [node("image", type, params), node("save", "image.save")],
  edges: [{ from: { node: "image", port }, to: { node: "save", port: "images" }, index: 0 }],
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "full-audit-cli-"));
  const state = { graph: graph("element.reference", "refs", { referencePaths: ["source.png"] }), outcome: "succeeded" };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const part of req) chunks.push(Buffer.from(part));
    let answer: unknown;
    if (req.url === "/api/health") answer = { app: "imggen2", version: "fixture" };
    else if (req.url === "/api/history/import-local") answer = { item: {
      filename: decodeURIComponent(String(req.headers["x-imggen2-original-filename"])) } };
    else if (req.url === "/api/sessions/fixture") answer = { session: { ...workflowToCanvasGraph(state.graph), graphVersion: 1 } };
    else if (req.method === "POST" && req.url === "/api/runs") {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      answer = body.dryRun ? { requestId: body.requestId, planHash: "fixture-hash", summary: { estimate: { spend: 2 } },
        steps: [{ nodeId: "image", disposition: "run", lane: { billing: "account" } }] } : { requestId: body.requestId };
    } else if (req.url?.startsWith("/api/runs/")) answer = {
      requestId: "fixture", runId: "fixture", state: state.outcome, steps: [{
        nodeId: "image", nodeType: "image.generate", state: state.outcome, attempts: [{
          state: "succeeded", result: { nodeId: "image", filename: "one.png", path: join(dir, "one.png") },
          results: ["one.png", "two.png"].map((filename) => ({ nodeId: "image", filename, path: join(dir, filename) })),
        }, ...(state.outcome === "succeeded" ? [] : [{
          state: state.outcome === "failed" ? "failed" : "unknown", reasonCode: "REQUEST_FAILED",
          stage: null, result: null, results: [],
        }])],
      }],
    };
    else if (req.url?.startsWith("/generated/")) { res.end(png); return; }
    else { res.statusCode = 404; answer = { error: "fixture route absent" }; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  async function run(args: string[]) {
    return runSelf([String(args[0]), String(args[1]), "--server", base, ...args.slice(2)]);
  }
  return { dir, state, run, async close() {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } };
}

test("CLI-01 imports ASCII and Korean original filenames through the CLI", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  for (const filename of ["ascii.png", "사진.png"]) {
    await writeFile(join(f.dir, filename), png);
    const result = await f.run(["history", "import", join(f.dir, filename), "--json"]);
    assert.equal(result.code, 0, result.stdout);
    assert.equal(JSON.parse(result.stdout).item.filename, filename);
  }
});

test("CLI-02 delivers stored originals for failed and unknown runs without clearing failure or limits", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  for (const name of ["one.png", "two.png"]) await writeFile(join(f.dir, name), png);
  for (const outcome of ["succeeded", "failed", "blocked_unknown"]) {
    f.state.outcome = outcome;
    const result: CallToolResult = await callTool(f.run, "heituz_result_files", { id: "fixture", files: ["one.png"] });
    const resource = result.content.find((item) => item.type === "resource");
    assert.ok(resource?.type === "resource" && "blob" in resource.resource);
    assert.deepEqual(Buffer.from(resource.resource.blob, "base64"), png);
    if (outcome !== "succeeded") {
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent?.ok, false);
      assert.equal(result.structuredContent?.state, outcome);
      assert.equal(result.structuredContent?.outcome, outcome === "failed" ? "failed" : "in-doubt");
      assert.ok(Array.isArray(result.structuredContent?.steps));
    }
    const limited = await callTool(f.run, "heituz_result_files", { id: "fixture", maxBytes: png.length - 1 });
    assert.equal(limited.isError, true);
    assert.equal(limited.content.filter((item) => item.type === "resource").length, 0);
  }
  const refused: CallToolResult = await callTool(async () => ({ code: 1, stdout: JSON.stringify({
    ok: false, code: "SERVER_UNREACHABLE", files: [{ filename: "one.png", path: join(f.dir, "one.png") }],
  }), stderr: "" }), "heituz_result_files", { id: "fixture" });
  assert.equal(refused.content.filter((item) => item.type === "resource").length, 0);
  assert.equal(refused.structuredContent?.code, "SERVER_UNREACHABLE");
});

test("CLI-03 saves refs, the primary image or the batch and refuses unavailable reference input", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  for (const [port, type, params, names] of [
    ["refs", "element.reference", { referencePaths: ["source.png"] }, ["source.png"]],
    ["image", "image.generate", { prompt: "fixture", n: 2 }, ["one.png"]],
    ["images", "image.generate", { prompt: "fixture", n: 2 }, ["one.png", "two.png"]],
  ] as const) {
    f.state.graph = graph(type, port, params);
    const out = join(f.dir, port);
    const result = await f.run(["graph", "run", "--session", "fixture", "--yes", "--out-dir", out, "--json"]);
    assert.equal(result.code, 0, result.stdout);
    assert.deepEqual((await readdir(out)).sort(), [...names].sort());
    for (const name of names) assert.deepEqual(await readFile(join(out, name)), png);
  }
  f.state.graph = graph("element.reference", "refs", { elementId: "unsupported-asset" });
  const out = join(f.dir, "unsupported");
  const refused = await f.run(["graph", "run", "--session", "fixture", "--yes", "--out-dir", out, "--json"]);
  assert.equal(refused.code, 2, refused.stdout);
  assert.equal(JSON.parse(refused.stdout).code, "INVALID_ARGUMENT");
  assert.notEqual(JSON.parse(refused.stdout).steps[0].state, "succeeded");
  await assert.rejects(readdir(out), { code: "ENOENT" });
});
