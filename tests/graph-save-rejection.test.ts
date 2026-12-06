import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-graph-reject-"));
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = join(TEST_DIR, "sessions.db");

const db = await import("../lib/db.ts");
const sessions = await import("../lib/sessionStore.ts");
const { registerSessionRoutes } = await import("../routes/sessions.ts");
const { GRAPH_DATA_MAX_CHARS, GRAPH_FIELD_MAX_CHARS, GRAPH_MAX_EDGES, GRAPH_MAX_NODES, isGraphSaveErrorCode } = await import("../shared/graph/payload.ts");
const { MAX_GENERATION_PROMPT_CHARS } = await import("../lib/generationInputValidation.ts");

let server: Server;
let base = "";
let sessionId = "";

before(async () => {
  const app = express();
  app.use(express.json({ limit: "20mb" }));
  registerSessionRoutes(app, {} as never);
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sessionId = sessions.createSession({ title: "reject" }).id;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

type SaveBody = { nodes: unknown[]; edges: unknown[] };
async function put(body: SaveBody, version: number) {
  const res = await fetch(`${base}/api/sessions/${sessionId}/graph`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "If-Match": String(version) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Record<string, any> };
}
const current = () => sessions.getSession(sessionId)!;
const keep = { nodes: [{ id: "keep", x: 1, y: 2, data: { prompt: "keep me" } }], edges: [] };

describe("a graph save that cannot be stored exactly is refused, never trimmed", () => {
  it("accepts a normal graph", async () => {
    const saved = await put(keep, 0);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.graphVersion, 1);
    assert.equal("droppedEdges" in saved.body, false);
  });

  it("refuses 2.5 million characters of node data with 413 and leaves the stored graph alone", async () => {
    const before = current();
    const refused = await put({ nodes: [{ id: "big", x: 0, y: 0, data: { image: "A".repeat(2_500_000) } }], edges: [] }, 1);
    assert.equal(refused.status, 413);
    assert.equal(refused.body.error.code, "GRAPH_PAYLOAD_TOO_LARGE");
    assert.equal(refused.body.error.details.id, "big");
    assert.equal(refused.body.error.details.field, "data");
    assert.equal(refused.body.error.details.limit, GRAPH_DATA_MAX_CHARS);
    assert.ok(refused.body.error.details.chars > 2_500_000);
    assert.ok(!JSON.stringify(refused.body).includes("AAAAAAAAAA"), "the payload is not echoed back");
    const after = current();
    assert.equal(after.graphVersion, before.graphVersion, "no version bump");
    assert.deepEqual(after.nodes, before.nodes);
    assert.equal(after.nodes[0]!.data.prompt, "keep me");
  });

  it("the limit is the size of the data as stored: exactly the limit passes, one more does not", async () => {
    const sizeFor = (pad: number) => JSON.stringify({ pad: "x".repeat(pad), parentServerNodeId: null, extraParentServerNodeIds: [] }).length;
    const exact = GRAPH_DATA_MAX_CHARS - sizeFor(0);
    assert.equal(sizeFor(exact), GRAPH_DATA_MAX_CHARS);
    const over = await put({ nodes: [{ id: "n", x: 0, y: 0, data: { pad: "x".repeat(exact + 1) } }], edges: [] }, 1);
    assert.equal(over.status, 413);
    assert.equal(over.body.error.details.chars, GRAPH_DATA_MAX_CHARS + 1);
    const fits = await put({ nodes: [{ id: "n", x: 0, y: 0, data: { pad: "x".repeat(exact) } }], edges: [] }, 1);
    assert.equal(fits.status, 200);
    assert.equal(JSON.stringify((current().nodes[0]!.data as { pad: string }).pad).length - 2, exact, "stored without a single character cut");
    await put(keep, 2);
  });

  it("refuses an id over 10,000 characters with 422 and accepts exactly 10,000", async () => {
    const tooLong = await put({ nodes: [{ id: "i".repeat(GRAPH_FIELD_MAX_CHARS + 1), x: 0, y: 0, data: {} }], edges: [] }, 3);
    assert.equal(tooLong.status, 422);
    assert.equal(tooLong.body.error.code, "GRAPH_FIELD_TOO_LONG");
    assert.equal(tooLong.body.error.details.field, "id");
    assert.equal(tooLong.body.error.details.chars, GRAPH_FIELD_MAX_CHARS + 1);
    const fits = await put({ nodes: [{ id: "i".repeat(GRAPH_FIELD_MAX_CHARS), x: 0, y: 0, data: {} }], edges: [] }, 3);
    assert.equal(fits.status, 200);
    assert.equal(current().nodes[0]!.id.length, GRAPH_FIELD_MAX_CHARS);
    await put(keep, 4);
  });

  it("refuses an edge whose source is over 10,000 characters instead of cutting it", async () => {
    const longId = "s".repeat(GRAPH_FIELD_MAX_CHARS + 1);
    const refused = await put({
      nodes: [{ id: "a", x: 0, y: 0, data: {} }, { id: "b", x: 0, y: 0, data: {} }],
      edges: [{ id: "e", source: longId, target: "b", data: {} }],
    }, 5);
    assert.equal(refused.status, 422);
    assert.equal(refused.body.error.code, "GRAPH_FIELD_TOO_LONG");
    assert.equal(refused.body.error.details.kind, "edge");
    assert.equal(refused.body.error.details.field, "source");
  });

  it("refuses a node without an id, and node data that is not an object", async () => {
    const noId = await put({ nodes: [{ x: 0, y: 0, data: {} }], edges: [] }, 5);
    assert.equal(noId.status, 422);
    assert.equal(noId.body.error.code, "GRAPH_NODE_INVALID");
    const arrayData = await put({ nodes: [{ id: "a", x: 0, y: 0, data: [1, 2] }], edges: [] }, 5);
    assert.equal(arrayData.status, 422);
    assert.equal(arrayData.body.error.details.field, "data");
    assert.equal(current().nodes[0]!.data.prompt, "keep me");
  });

  it("refuses data that cannot become JSON", () => {
    assert.throws(
      () => sessions.saveGraph(sessionId, { nodes: [{ id: "a", x: 0, y: 0, data: { n: 10n } }], edges: [], expectedVersion: 5 }),
      (error: { code?: string; status?: number }) => error.code === "GRAPH_DATA_UNSERIALIZABLE" && error.status === 422,
    );
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.throws(
      () => sessions.saveGraph(sessionId, { nodes: [{ id: "a", x: 0, y: 0, data: circular }], edges: [], expectedVersion: 5 }),
      (error: { code?: string }) => error.code === "GRAPH_DATA_UNSERIALIZABLE",
    );
    assert.equal(current().graphVersion, 5);
  });

  it("an edge to a node that is not in the save is dropped, and the response says so", async () => {
    const saved = await put({
      nodes: [{ id: "a", x: 0, y: 0, data: {} }, { id: "b", x: 0, y: 0, data: {} }],
      edges: [
        { id: "ok", source: "a", target: "b", data: {} },
        { id: "dangling", source: "a", target: "gone", data: {} },
      ],
    }, 5);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.droppedEdges, 1);
    assert.deepEqual(current().edges.map((e) => e.id), ["ok"]);
  });

  it("a stale version is still a 409 and a good save after a refusal still works", async () => {
    const stale = await put(keep, 1);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, "GRAPH_VERSION_CONFLICT");
    const version = current().graphVersion;
    const saved = await put(keep, version);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.graphVersion, version + 1);
  });

  it("a finished node holding a 32,000-character prompt of newlines and quotes, three times over, is stored whole", async () => {
    const prompt = '"quoted"\nline\n'.repeat(Math.ceil(32_000 / 14)).slice(0, 32_000);
    assert.equal(prompt.length, MAX_GENERATION_PROMPT_CHARS);
    const finished = {
      prompt, status: "ready", imageUrl: "/generated/done.png", serverNodeId: "srv-1",
      resultExecution: {
        request: { prompt, provider: "oauth", model: "gpt-6-luna", size: "1024x1024" },
        referenceDigests: [], mpw: [],
        result: { nodeId: "srv-1", url: "/generated/done.png", actualPrompt: prompt },
      },
    };
    const stored = JSON.stringify(finished).length;
    assert.ok(stored > 100_000, `the fixture must exceed the old 100,000 limit (got ${stored})`);
    assert.ok(stored < GRAPH_DATA_MAX_CHARS);
    const saved = await put({ nodes: [{ id: "finished", x: 0, y: 0, data: finished }], edges: [] }, current().graphVersion);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const data = current().nodes[0]!.data as typeof finished;
    assert.equal(data.prompt, prompt);
    assert.equal(data.resultExecution.request.prompt, prompt);
    assert.equal(data.resultExecution.result.actualPrompt, prompt);
    await put(keep, current().graphVersion);
  });

  it("a node that carries a base64 image (2.5 million characters) is still refused", async () => {
    const refused = await put({ nodes: [{ id: "image", x: 0, y: 0, data: { b64: "A".repeat(2_500_000) } }], edges: [] }, current().graphVersion);
    assert.equal(refused.status, 413);
    assert.equal(refused.body.error.code, "GRAPH_PAYLOAD_TOO_LARGE");
    assert.equal(refused.body.error.details.limit, 512_000, "the documented limit");
    assert.equal(current().nodes[0]!.data.prompt, "keep me");
  });

  it("more than 500 nodes is GRAPH_TOO_LARGE with the counts the UI shows, and nothing is stored", async () => {
    const before = current();
    const nodes = Array.from({ length: GRAPH_MAX_NODES + 1 }, (_, i) => ({ id: `n${i}`, x: 0, y: 0, data: {} }));
    const refused = await put({ nodes, edges: [] }, before.graphVersion);
    assert.equal(refused.status, 413);
    assert.equal(refused.body.error.code, "GRAPH_TOO_LARGE");
    assert.deepEqual(refused.body.error.details, { nodes: GRAPH_MAX_NODES + 1, edges: 0, maxNodes: GRAPH_MAX_NODES, maxEdges: GRAPH_MAX_EDGES });
    assert.ok(isGraphSaveErrorCode(refused.body.error.code), "it is one of the codes the UI maps to a toast");
    assert.equal(current().graphVersion, before.graphVersion);
  });
});
