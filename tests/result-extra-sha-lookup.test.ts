import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * An attempt can leave several files (the other images of a multimode or form-template call, `extraResults`). Each of them
 * is a stored result in its own right: it is found by its own sha256, and the bytes read back are that file's, not the
 * primary one's.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-extra-sha-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { registerResultRoutes } = await import("../routes/results.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { subscribe } = await import("../lib/eventBus.ts");
const dbModule = await import("../lib/db.ts");
const { getRunCore } = await import("../lib/engine/service.ts");
const { findResultBySha256, getAttempt, patchAttempt } = await import("../lib/engine/ledger.ts");
const { resolveClientReferences } = await import("../lib/engine/request/references.ts");

let provider: Server;
let app: Server;
let base = "";
let png: Buffer;
let ctx: ReturnType<typeof createTestRuntimeContext>;
const events: Array<{ jobId: string; event: string; data: Record<string, unknown> }> = [];
let unsubscribe: (() => void) | undefined;

before(async () => {
  png = await tinyPng();
  const upstream = express();
  upstream.use(express.json({ limit: "4mb" }));
  upstream.post("/v1/responses", (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], (_req, res) => {
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } },
  });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  registerResultRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  unsubscribe = subscribe((entry) => events.push({ jobId: entry.jobId, event: entry.event, data: entry.data }));
});

after(async () => {
  unsubscribe?.();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => { events.length = 0; });

const FORM = { prompt: "a harbour at dusk", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low" };
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function done(requestId: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = events.find((entry) => entry.jobId === requestId && entry.event === "done");
    if (found) return found.data as { filename: string; runId: string };
    const failed = events.find((entry) => entry.jobId === requestId && entry.event === "error");
    if (failed) throw new Error(`run failed: ${JSON.stringify(failed.data)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no done event for ${requestId}`);
}

/** A succeeded run whose attempt also published a second, different file (what a multimode call leaves). */
async function runWithExtra(requestId: string) {
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ template: { id: "basic-image", bindings: FORM }, requestId }) });
  assert.equal(res.status, 202);
  const result = await done(requestId);
  const core = getRunCore();
  const attempt = core.db.prepare("SELECT id FROM attempts WHERE run_id = ?").get(result.runId) as { id: string };
  const primary = await readFile(join(DIR, "generated", result.filename));
  const extraBytes = Buffer.concat([primary, Buffer.from(`extra-${requestId}`)]);
  const extraName = `extra-${requestId}.png`;
  await writeFile(join(DIR, "generated", extraName), extraBytes);
  const patched = patchAttempt(core.db, attempt.id, ["succeeded"], { extraResults: [{ filename: extraName, sha256: sha256(extraBytes), bytes: extraBytes.length }] });
  assert.equal(patched, true);
  return { attemptId: attempt.id, primary: { filename: result.filename, bytes: primary, sha: sha256(primary) }, extra: { filename: extraName, bytes: extraBytes, sha: sha256(extraBytes) } };
}

describe("a result file after the first of an attempt is found by its own hash", () => {
  it("the ledger names the file the hash belongs to, for the primary and for the extra", async () => {
    const made = await runWithExtra("extra-ledger");
    const db = getRunCore().db;
    const primary = findResultBySha256(db, made.primary.sha);
    assert.equal(primary?.attempt.id, made.attemptId);
    assert.equal(primary?.filename, made.primary.filename);
    const extra = findResultBySha256(db, made.extra.sha);
    assert.equal(extra?.attempt.id, made.attemptId);
    assert.equal(extra?.filename, made.extra.filename);
    assert.equal(findResultBySha256(db, "0".repeat(64)), null);
    assert.equal(getAttempt(db, made.attemptId)?.extraResults.length, 1);
  });

  it("GET /api/results/by-sha serves both files with their own bytes, and a hash nobody has stays 404", async () => {
    const made = await runWithExtra("extra-route");
    assert.notEqual(made.primary.sha, made.extra.sha);
    for (const file of [made.primary, made.extra]) {
      const res = await fetch(`${base}/api/results/by-sha/${file.sha}`);
      assert.equal(res.status, 200, file.filename);
      const body = await res.json() as { filename: string; sha256: string; bytes: number; url: string };
      // The fixture provider returns the same image every time, so another run's primary may share the hash: only the extra's name is unique.
      if (file === made.extra) assert.equal(body.filename, file.filename);
      assert.equal(body.sha256, file.sha);
      assert.equal(body.bytes, file.bytes.length);
      const served = await readFile(join(DIR, "generated", decodeURIComponent(body.url.replace("/generated/", ""))));
      assert.equal(sha256(served), file.sha);
    }
    assert.equal((await fetch(`${base}/api/results/by-sha/${"0".repeat(64)}`)).status, 404);
  });

  it("a reference by the hash of the second file reads that file's bytes", async () => {
    const made = await runWithExtra("extra-ref");
    const db = getRunCore().db;
    const [primaryB64, extraB64] = await resolveClientReferences(ctx, db, [{ result: made.primary.sha }, { result: made.extra.sha }], "n1");
    assert.equal(Buffer.from(primaryB64!, "base64").equals(made.primary.bytes), true);
    assert.equal(Buffer.from(extraB64!, "base64").equals(made.extra.bytes), true);
    await assert.rejects(resolveClientReferences(ctx, db, [{ result: "f".repeat(64) }], "n1"), { code: "REFERENCE_RESULT_NOT_FOUND" });
  });
});
