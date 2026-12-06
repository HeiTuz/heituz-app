import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * "Check again" over HTTP, on the one lane whose accepted tasks can be asked about (KIE). The fake
 * provider counts createTask calls: every scenario here ends with exactly one, the original.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-reconcile-api-"));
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
const { KIE_MODEL } = await import("../lib/kie/schema.ts");
const service = await import("../lib/engine/service.ts");
const { subscribe } = await import("../lib/eventBus.ts");
const events: Array<{ jobId: string; event: string; data: Record<string, unknown> }> = [];
const unsubscribe = subscribe((entry) => events.push({ jobId: entry.jobId, event: entry.event, data: entry.data }));

let png: Buffer;
let creates = 0;
let queryMode: "fail" | "gate" | "ok" = "fail";
let queries = 0;
let openGate: (() => void) | null = null;
let app: Server;
let base = "";

before(async () => {
  png = await tinyPng();
  const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }), { headers: { "content-type": "application/json" } });
  const kieFetch = (async (url: string | URL) => {
    if (String(url).endsWith("/createTask")) { creates++; return json({ taskId: "task-r" }); }
    queries++;
    if (queryMode === "fail") return new Response("{}", { status: 503 });
    if (queryMode === "gate") await new Promise<void>((resolve) => { openGate = resolve; });
    return json({ taskId: "task-r", state: "success", resultJson: JSON.stringify({ resultUrls: ["https://fixture.invalid/a.png"] }) });
  }) as typeof fetch;
  const ctx = createTestRuntimeContext({ rootDir: DIR, kieApiKey: "kie-fixture", kiePollDelayMs: 0, kieFetch, kieDownloadImage: async () => new Uint8Array(png),
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "4mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  unsubscribe();
  openGate?.();
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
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

test("a parked KIE task is looked up on request: one lookup at a time, GET only, and the result goes to the same attempt", async () => {
  const created = sessions.createSession({ title: "reconcile" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [{ id: "n1", x: 0, y: 0, data: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", status: "empty" } }], edges: [] }) as { graphVersion: number };
  const submit = (requestId: string, extra: Record<string, unknown> = {}) => json("/api/runs", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: created.id, graphVersion: saved.graphVersion, targets: ["n1"], mode: "node", requestId,
      settings: { format: "png" }, ...extra }) });

  queryMode = "fail";
  assert.equal((await submit("kie-reconcile")).status, 202);
  const parked = await until("kie-reconcile", (v) => attemptOf(v)?.state === "accepted" && attemptOf(v)?.stage === "resume-pending");
  const attemptId = attemptOf(parked).attemptId;
  assert.equal(attemptOf(parked).reconcilable, true);
  assert.equal(creates, 1);
  // The app is told the outcome is unknown (so it shows "checking", not "failed, retry") although the code is an ordinary HTTP error.
  const told = events.find((entry) => entry.jobId === "kie-reconcile" && entry.event === "error");
  assert.equal(told?.data.outcome, "unknown");
  assert.equal((await submit("kie-plain-again")).body.error.code, "RUN_STEP_UNCERTAIN", "while parked, one more click is not allowed to pay twice");
  assert.equal(creates, 1);

  // A lookup that finds nothing new parks the task again, with the reason, and stays repeatable.
  const failing = await json("/api/runs/kie-reconcile/reconcile", { method: "POST" });
  assert.equal(failing.status, 202);
  assert.equal(failing.body.lookupStarted, true);
  assert.equal(attemptOf(failing.body.run).stage, "resumed", "taken over before the lookup starts, so a reader sees it as being worked on");
  const again = await until("kie-reconcile", (v) => attemptOf(v)?.stage === "resume-pending" && attemptOf(v)?.state === "accepted");
  assert.equal(attemptOf(again).attemptId, attemptId);
  assert.equal(creates, 1);

  // A lookup that is slow: a second "check again" during it does nothing, and the answer lands on the same attempt.
  queryMode = "gate";
  const first = await json("/api/runs/kie-reconcile/reconcile", { method: "POST" });
  assert.equal(first.status, 202);
  const during = await json("/api/runs/kie-reconcile/reconcile", { method: "POST" });
  assert.deepEqual([during.status, during.body.action, during.body.lookupStarted], [200, "owner-running", false]);
  const waitStarted = Date.now() + 3000;
  while (!openGate && Date.now() < waitStarted) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(openGate, "the provider's task was asked about");
  openGate!();
  const done = await until("kie-reconcile", (v) => v.state === "succeeded");
  assert.equal(attemptOf(done).attemptId, attemptId, "the late result is attributed to the original attempt");
  assert.ok(attemptOf(done).result.filename);
  assert.equal(creates, 1, "no createTask beyond the first, ever");
  const after = await json("/api/runs/kie-reconcile/reconcile", { method: "POST" });
  assert.equal(after.body.action, "already-final");
  queryMode = "ok";
  assert.equal((await submit("kie-next")).status, 202, "and the node is free again");
  await until("kie-next", (v) => v.state === "succeeded");
  assert.equal(creates, 2, "the next run is the user's own, and the only other createTask");
});
