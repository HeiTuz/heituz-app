import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import Database from "better-sqlite3";
import sharp from "sharp";
import { RUN_PLAN_SCHEMA_ID } from "../shared/run/index.ts";
import { createRun, getAttempt } from "../lib/engine/ledger.ts";
import { migrateRunLedger } from "../lib/engine/schema.ts";
import { commitResult, containedResultPath } from "../lib/engine/resultCommit.ts";
import { prepareNodeStep } from "../lib/engine/nodeStepPrepare.ts";
import { createTestRuntimeContext } from "../lib/runtimeContext.ts";
import { config } from "../config.ts";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * A result file name is built from the attempt's output node id and the image format. Both
 * must stay inside the generated directory whatever they contain: separators, "..", absolute
 * paths and unsupported extensions are refused, never rewritten, and nothing is written.
 */

const root = mkdtempSync(join(tmpdir(), "imggen2-path-safety-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** root/ (everything an escape could reach), root/generated (the only legal target). */
function sandbox(name: string) {
  const base = join(root, name);
  const generated = join(base, "generated");
  mkdirSync(generated, { recursive: true });
  const everything = () => readdirSync(base, { recursive: true }).map(String).sort();
  return { base, generated, everything };
}

function attemptWith(outputNodeId: string) {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  migrateRunLedger(db);
  const reuse = { policy: "never" as const, candidate: null, applied: false };
  createRun(db, {
    runId: "run_1", requestId: "req_1", fingerprint: "fp", steps: [{ id: "stp_1", ordinal: 0, nodeId: "n1", nodeType: "image.generate", typeVersion: 1, inputHash: "i", requestHash: "r", reuse }],
    plan: { schema: RUN_PLAN_SCHEMA_ID, source: "direct", sessionId: null, graphVersion: null, mode: "node", targets: ["n1"], spendCap: null, upstreamReuse: null, unchanged: [],
      summary: { run: 0, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } }, steps: [] },
    attempts: [{ id: "att_1", stepId: "stp_1", number: 1, supersedes: null, provider: "oauth", model: "m", renderer: null, billing: "dev", supportsReconcile: false,
      requestHash: "r", inputHash: "i", requestSnapshot: {}, outputNodeId, ownerPid: process.pid, ownerInstance: "x" }],
  });
  db.prepare("UPDATE attempts SET status = 'submitting' WHERE id = 'att_1'").run();
  return { db, attempt: getAttempt(db, "att_1")! };
}

const BAD_EXTENSIONS = ["../escaped", "/tmp/escaped", "png/../../escaped", "png/x", "png\\x", "gif", "", "png\0", ".png", "pn g"];
const BAD_NODE_IDS = ["../escaped", "/tmp/escaped", "a/b", "a\\b", "..", ".", "", "n_1\0", "n 1", "n_1.png", "C:\\x", "a".repeat(200)];

for (const format of ["jpeg", "webp"] as const) {
  test(`committing ${format} keeps decoded provider pixels unchanged`, async () => {
    const raw = Buffer.from(Array.from({ length: 96 * 64 * 3 }, (_, i) => (i * 31 + Math.floor(i / 19)) % 256));
    const source = await sharp(raw, { raw: { width: 96, height: 64, channels: 3 } }).toFormat(format, { quality: 97 }).toBuffer();
    const box = sandbox(`lossless-${format}`);
    const { db, attempt } = attemptWith(`n_lossless_${format}`);
    try {
      const result = await commitResult(db, attempt, { b64: source.toString("base64"), ext: format, meta: { prompt: "preserve provider pixels" } }, box.generated);
      const stored = readFileSync(join(box.generated, result.filename));
      assert.ok((await sharp(stored).raw().toBuffer()).equals(await sharp(source).raw().toBuffer()), "committed pixels differ from the provider image");
      assert.equal(getAttempt(db, "att_1")!.status, "succeeded");
    } finally {
      db.close();
    }
  });
}

test("a result with an unsupported or path-like extension is refused and nothing is written anywhere", async () => {
  const png = (await tinyPng()).toString("base64");
  for (const ext of BAD_EXTENSIONS) {
    const box = sandbox(`ext-${Buffer.from(ext).toString("hex") || "empty"}`);
    const before = box.everything();
    const { db, attempt } = attemptWith("n_ok");
    await assert.rejects(commitResult(db, attempt, { b64: png, ext, meta: {} }, box.generated), /extension|format/i, JSON.stringify(ext));
    assert.deepEqual(box.everything(), before, `no file created for ext ${JSON.stringify(ext)}`);
    assert.equal(getAttempt(db, "att_1")!.stage, null, "no commit intent was recorded either");
  }
});

test("an output node id with separators, dots or other unsafe characters is refused, never sanitized", async () => {
  const png = (await tinyPng()).toString("base64");
  for (const nodeId of BAD_NODE_IDS) {
    const box = sandbox(`id-${Buffer.from(nodeId).toString("hex").slice(0, 24) || "empty"}`);
    const before = box.everything();
    const { db, attempt } = attemptWith(nodeId);
    await assert.rejects(commitResult(db, attempt, { b64: png, ext: "png", meta: {} }, box.generated), /node id|unsafe/i, JSON.stringify(nodeId));
    assert.deepEqual(box.everything(), before, `no file created for node id ${JSON.stringify(nodeId)}`);
  }
});

test("a normal node id and extension still commit inside the generated directory", async () => {
  const png = (await tinyPng()).toString("base64");
  const box = sandbox("fine");
  const { db, attempt } = attemptWith("n_0a1b2c-D");
  const result = await commitResult(db, attempt, { b64: png, ext: "jpeg", meta: {} }, box.generated);
  assert.equal(result.filename, "n_0a1b2c-D.jpeg");
  assert.deepEqual(readdirSync(box.generated).sort(), ["n_0a1b2c-D.jpeg", "n_0a1b2c-D.jpeg.json"]);
});

test("the final image and sidecar paths must sit directly in the generated directory", () => {
  const box = sandbox("contain");
  assert.equal(containedResultPath(box.generated, "n_1.png"), join(box.generated, "n_1.png"));
  assert.equal(containedResultPath(box.generated, "n_1.png.json"), join(box.generated, "n_1.png.json"));
  for (const name of ["../n.png", "/abs/n.png", "sub/n.png", "sub/../../n.png", "..", ".", "", "n\0.png"]) {
    assert.throws(() => containedResultPath(box.generated, name), /outside|unsafe|empty/i, JSON.stringify(name));
  }
});

function ctxFor() {
  return createTestRuntimeContext({ apiKey: "sk-x", oauthReadyState: "ready", kieApiKey: "kie-x", geminiApiKey: "g", xaiApiKey: "x", rootDir: root,
    config: { ...config, storage: { ...config.storage, generatedDir: join(root, "prep") } } });
}

test("every provider's requested format is checked against the allowlist before anything is prepared", async () => {
  const ctx = ctxFor();
  const lanes: Array<Record<string, unknown>> = [
    { provider: "oauth" }, { provider: "api" }, { provider: "kie", model: "gpt-image-2-text-to-image", size: "1024x1024" },
    { provider: "gemini-api" }, { provider: "grok-api" }, { provider: "atlascloud" }, { provider: "minimax" }, { provider: "nai" },
  ];
  for (const lane of lanes) {
    for (const format of ["../../escaped", "/tmp/escaped", "png/../../x", "a/b", "gif", "", "png\0"]) {
      const outcome = await prepareNodeStep(ctx, { prompt: "p", format, ...lane } as never, { requestId: "r" });
      assert.equal(outcome.ok, false, `${String(lane.provider)} accepted format ${JSON.stringify(format)}`);
      if (outcome.ok === false) assert.deepEqual([outcome.rejection.status, (outcome.rejection.body.error as { code: string }).code], [400, "INVALID_FORMAT"], `${String(lane.provider)} ${JSON.stringify(format)}`);
    }
  }
});

test("the supported formats are still accepted on a lane that picks its own output format", async () => {
  const ctx = ctxFor();
  for (const format of ["png", "jpeg", "jpg", "webp"]) {
    const outcome = await prepareNodeStep(ctx, { prompt: "p", format, provider: "kie", model: "gpt-image-2-text-to-image", size: "1024x1024" } as never, { requestId: "r" });
    assert.equal(outcome.ok, true, format);
  }
});
