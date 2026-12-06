import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import { FakeFalQueue } from "./_fakeFalQueue.ts";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * A mixed plan over the run API: the prompt step runs on the user's own account (MPW) and the image step on fal, which is
 * paid in credits. The plan is asked for first (nothing is stored or sent), then the plan the user confirmed is run under a
 * credit ceiling against the fake queue. fal is never reached; the queue is on 127.0.0.1.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-fal-mixed-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { MpwService } = await import("../lib/mpw/service.ts");
const dbModule = await import("../lib/db.ts");
const service = await import("../lib/engine/service.ts");

let fake: FakeFalQueue;
let app: Server;
let base = "";
let enhanceCalls = 0;

before(async () => {
  fake = await FakeFalQueue.start(await tinyPng());
  const mpwService = new MpwService({
    codex: { async enhance({ input }) { enhanceCalls++; return { finalPrompt: `ENHANCED: ${input}` }; } },
  });
  const ctx = createTestRuntimeContext({ rootDir: DIR, oauthReadyState: "ready", falPort: fake.port(), falPollDelayMs: 0, mpwService,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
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

const post = async (body: unknown) => {
  const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
};
const view = async (requestId: string) => (await (await fetch(`${base}/api/runs/${requestId}`)).json()) as any;
async function settled(requestId: string) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const v = await view(requestId);
    if (v.state && !["planned", "running", "awaiting_user"].includes(v.state)) return v;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not settle");
}

const BINDINGS = { prompt: "a harbour at dusk", provider: "fal", model: "seedream-5-5", size: "fal:1:1:1K", quality: "low", format: "png",
  mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" };
const form = (requestId: string, over: Record<string, unknown> = {}) => ({ template: { id: "basic-image", bindings: BINDINGS }, requestId, ...over });

test("MPW on the user's account plus an exactly priced fal image: the plan sends nothing, and the confirmed plan runs under a credit ceiling", async () => {
  const plan = await post(form("mixed-plan", { dryRun: true }));
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.deepEqual(plan.body.steps.map((step: any) => step.nodeType), ["mpw.enhance", "image.generate"]);
  const image = plan.body.steps[1];
  assert.equal(image.lane.provider, "fal");
  assert.equal(image.estimate.unit, "credits");
  assert.equal(image.estimate.basis, "exact");
  assert.ok(Number.isInteger(image.estimate.amount) && image.estimate.amount > 0);
  assert.equal(plan.body.summary.estimate.spend, image.estimate.amount, "the prompt step adds no credits");
  assert.equal(plan.body.summary.estimate.unavailableSteps, 0);
  assert.equal(fake.posts.length, 0, "a plan reaches nothing");
  assert.equal(enhanceCalls, 0);

  const run = await post(form("mixed-run", { expectedPlanHash: plan.body.planHash, spendCap: image.estimate.amount }));
  assert.equal(run.status, 202, JSON.stringify(run.body));
  const done = await settled("mixed-run");
  assert.equal(done.state, "succeeded", JSON.stringify(done.steps.map((step: any) => [step.nodeType, step.state, step.reasonCode])));
  assert.equal(enhanceCalls, 1);
  assert.equal(fake.posts.length, 1, "one fal submission for the one image step");
  assert.equal(fake.posts[0]!.endpoint, "bytedance/seedream/v5.5/text-to-image");
  assert.match(String(fake.posts[0]!.body.prompt), /^ENHANCED: /, "fal is sent the text the prompt step wrote");
});
