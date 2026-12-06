import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import { FakeFalQueue } from "./_fakeFalQueue.ts";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * A fal run over the run API, and "check again" over HTTP: the form and graph path of the app. The fake queue counts POSTs; the
 * whole story ends with exactly one.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-fal-api-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const dbModule = await import("../lib/db.ts");
const service = await import("../lib/engine/service.ts");

let fake: FakeFalQueue;
let app: Server;
let base = "";

before(async () => {
  fake = await FakeFalQueue.start(await tinyPng());
  const ctx = createTestRuntimeContext({ rootDir: DIR, falPort: fake.port(), falPollDelayMs: 0, config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "4mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  await fake.close();
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const json = async (path: string, init?: RequestInit) => {
  const res = await fetch(`${base}${path}`, init);
  return { status: res.status, body: await res.json() as any };
};
const view = async (requestId: string) => (await json(`/api/runs/${requestId}`)).body;
const attemptOf = (v: any) => v.steps[0].attempts.at(-1);
async function until(requestId: string, ok: (v: any) => boolean, ms = 8000) {
  const deadline = Date.now() + ms;
  let last: any;
  while (Date.now() < deadline) {
    last = await view(requestId);
    if (ok(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`condition not reached: ${JSON.stringify(last?.steps?.[0]?.attempts?.at(-1))}`);
}

test("a fal run over the run API: planned with a credit price, run, and the parked one is looked up on request - GET only, same attempt", async () => {
  const created = sessions.createSession({ title: "fal api" });
  const node = { id: "n1", x: 0, y: 0, data: { prompt: "a blue square", provider: "fal", model: "seedream-5-5", size: "fal:1:1:1K", quality: "low", status: "empty" } };
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [node], edges: [] }) as { graphVersion: number };
  const submit = (requestId: string) => json("/api/runs", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: created.id, graphVersion: saved.graphVersion, targets: ["n1"], mode: "node", requestId, settings: { format: "png", quality: "low" } }) });

  fake.statusHttp = { status: 503, times: 99 };
  const first = await submit("fal-api-1");
  assert.equal(first.status, 202, JSON.stringify(first.body));
  const parked = await until("fal-api-1", (v) => attemptOf(v)?.state === "accepted" && attemptOf(v)?.stage === "resume-pending");
  assert.equal(attemptOf(parked).reconcilable, true);
  assert.equal(parked.steps[0].estimate.unit, "credits");
  assert.ok(parked.steps[0].estimate.amount > 0);
  assert.match(parked.steps[0].estimate.source, /^fal-price:FAL-DEV-/);
  assert.equal(fake.posts.length, 1);
  assert.equal((await submit("fal-api-again")).body.error.code, "RUN_STEP_UNCERTAIN", "while parked, one more click is not allowed to pay twice");

  fake.statusHttp = null;
  const check = await json("/api/runs/fal-api-1/reconcile", { method: "POST" });
  assert.equal(check.status, 202);
  assert.equal(check.body.lookupStarted, true);
  const done = await until("fal-api-1", (v) => v.state === "succeeded");
  assert.equal(attemptOf(done).attemptId, attemptOf(parked).attemptId);
  assert.ok(attemptOf(done).result.filename);
  assert.equal(fake.posts.length, 1, "no POST beyond the first, ever");
  assert.equal((await json("/api/runs/fal-api-1/reconcile", { method: "POST" })).body.action, "already-final");
});

test("a price the user saw is part of the plan they confirmed: when the price policy moves before the run, the run is refused as PLAN_CHANGED and nothing is sent", async () => {
  const created = sessions.createSession({ title: "fal plan hash" });
  const node = { id: "n1", x: 0, y: 0, data: { prompt: "a blue square", provider: "fal", model: "seedream-5-5", size: "fal:1:1:1K", quality: "low", status: "empty" } };
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [node], edges: [] }) as { graphVersion: number };
  const submission = (requestId: string, extra: Record<string, unknown>) => ({ sessionId: created.id, graphVersion: saved.graphVersion, targets: ["n1"], mode: "node",
    requestId, settings: { format: "png", quality: "low" }, ...extra });
  const post = (body: Record<string, unknown>) => json("/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const posts = fake.posts.length;

  const shown = await post(submission("fal-plan-shown", { dryRun: true }));
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  const before = shown.body.steps[0].estimate;
  assert.equal(before.unit, "credits");

  writeFileSync(join(DIR, "pricing-policy.json"), JSON.stringify({ usdKrw: 1800 }));
  try {
    const refused = await post(submission("fal-plan-run", { expectedPlanHash: shown.body.planHash }));
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, "PLAN_CHANGED");
    assert.notEqual(refused.body.error.details.planHash, shown.body.planHash);
    assert.equal(fake.posts.length, posts, "the changed price stopped the run before anything left for fal");
    const now = (await post(submission("fal-plan-shown-again", { dryRun: true }))).body.steps[0].estimate;
    assert.ok(now.amount > before.amount, "the dearer exchange rate is in the new price");
    assert.notEqual(now.source, before.source, "and the price version says the table or policy changed");
  } finally {
    rmSync(join(DIR, "pricing-policy.json"), { force: true });
  }
});
