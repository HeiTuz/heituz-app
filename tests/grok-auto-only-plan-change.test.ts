import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";

/**
 * A Grok account node saved without a quality keeps the plan it always had: the server plans grok-imagine-image with the panel's
 * medium, which is the pre-decision hash (LEGACY_GROK_BEFORE_AUTO_ONLY.unset in tests/model-controls-hash-parity.test.ts, mirrored
 * here so this file stands alone at the route boundary). A plan the user confirmed with that hash is therefore still the server's
 * plan and is not refused; a dry run shows it and writes nothing. Nothing is sent to Grok.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-grok-plan-change-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
config.storage.configDir = DIR;
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const dbModule = await import("../lib/db.ts");
const service = await import("../lib/engine/service.ts");
const { seedGrokAuth } = await import("./_grokAuthFixture.ts");

let app: Server;
let base = "";

before(async () => {
  seedGrokAuth({ configDir: DIR });
  const ctx = createTestRuntimeContext({ grokAuthConfigDir: DIR, rootDir: DIR,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated"), configDir: DIR } } });
  const server = express();
  server.use(express.json({ limit: "4mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const LEGACY_PLAN_HASH = "726af3a289430b5196984006a555cf1dfe094b96bd4da088d77d4b50aa307a2e";
const HIGH_PLAN_HASH = "dda10f074f58378f8652abd7363bfbf62b6de1ce66f45d1560a0edeb6ac46a90";
const ledgerRows = (): number[] => ["runs", "run_steps", "attempts"].map((table) => (dbModule.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

test("a Grok plan confirmed with the legacy hash is still the server's plan; a dry run shows it and writes nothing", async () => {
  const created = sessions.createSession({ title: "grok auto-only plan change" });
  const nodes = [
    { id: "t", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a quiet harbour" } },
    { id: "g", x: 100, y: 0, data: { provider: "grok", model: "grok-imagine-image", size: "grok:16:9:2k", status: "empty" } },
  ];
  const edges = [{ id: "t-g", source: "t", target: "g", data: { targetHandle: "prompt" } }];
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes, edges }) as { graphVersion: number };
  const submission = (requestId: string, extra: Record<string, unknown>) => ({ sessionId: created.id, graphVersion: saved.graphVersion,
    targets: ["g"], mode: "node", requestId, settings: { provider: "grok", model: "grok-imagine-image", size: "grok:16:9:2k", webSearchEnabled: true }, ...extra });
  const post = async (body: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as { planHash?: string; error?: { code?: string; details?: Record<string, unknown> } } };
  };
  const before = ledgerRows();

  const confirmed = await post(submission("grok-plan-legacy", { expectedPlanHash: LEGACY_PLAN_HASH, dryRun: true }));
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.planHash, LEGACY_PLAN_HASH, "the plan the user confirmed is the plan the server builds");
  assert.notEqual(confirmed.body.planHash, HIGH_PLAN_HASH, "and it is not the high plan");
  assert.deepEqual(ledgerRows(), before, "a dry run writes nothing");

  const shown = await post(submission("grok-plan-fresh", { dryRun: true }));
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.equal(shown.body.planHash, LEGACY_PLAN_HASH, "the same hash a plan was confirmed with before");
  assert.deepEqual(ledgerRows(), before, "a dry run writes nothing");
});
