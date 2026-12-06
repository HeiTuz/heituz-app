import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * The MPW step of a form run: `mpw.enhance` is a step of the run like any other, with its own attempt in the ledger. The
 * prompt writer here is a fake engine whose calls are counted, so "asked once" and "not asked again" are numbers.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-mpw-step-"));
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
const { subscribe } = await import("../lib/eventBus.ts");
const dbModule = await import("../lib/db.ts");
const { getRunCore } = await import("../lib/engine/service.ts");
const ledger = await import("../lib/engine/ledger.ts");

type Behaviour = "write" | "fail" | "hang";
let behaviour: Behaviour = "write";
let renderMode: "ok" | "drop" = "ok";
let enhanceCalls = 0;
let enhanceInputs: string[] = [];
let renderCalls = 0;
let renderedPrompts: string[] = [];
let provider: Server;
let app: Server;
let base = "";
let png: Buffer;
const events: Array<{ jobId: string; event: string; data: Record<string, unknown> }> = [];
let unsubscribe: (() => void) | undefined;

before(async () => {
  png = await tinyPng();
  const upstream = express();
  upstream.use(express.json({ limit: "4mb" }));
  upstream.post("/v1/responses", (req, res) => {
    renderedPrompts.push(JSON.stringify(req.body));
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], (req, res) => {
    renderCalls++;
    if (renderMode === "drop") { res.socket?.destroy(); return; }
    renderedPrompts.push(JSON.stringify(req.body));
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  const mpwService = new MpwService({
    codex: {
      async enhance({ input, signal }) {
        enhanceCalls++;
        enhanceInputs.push(input);
        if (behaviour === "fail") throw new Error("engine exploded");
        if (behaviour === "hang") await new Promise<never>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
        return { finalPrompt: `ENHANCED#${enhanceCalls}: ${input}` };
      },
    },
  });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } },
    mpwService,
  });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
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

beforeEach(() => { renderMode = "ok"; behaviour = "write"; enhanceCalls = 0; enhanceInputs = []; renderCalls = 0; renderedPrompts = []; events.length = 0; });

let counter = 0;
/** Every test writes its own prompt: the ledger outlives a test, and an earlier text for the same input would be taken. */
const fresh = (label: string) => `${label} ${++counter} ${Date.now()}`;
const FORM = { prompt: "a harbour at dusk", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" };

const post = (body: unknown) => fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>;
const form = (requestId: string, bindings: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  ({ template: { id: "basic-image", bindings }, requestId, ...over });

async function settled(requestId: string) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const view = await get(`/api/runs/${requestId}`);
    if (view.state && !["planned", "running", "awaiting_user"].includes(view.state)) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not settle");
}

const stepOf = (view: any, nodeType: string) => view.steps.find((step: any) => step.nodeType === nodeType);

describe("the MPW step", () => {
  it("is asked once, and the image step is sent with the text it wrote", async () => {
    const bindings = { ...FORM, prompt: fresh("harbour") };
    const res = await post(form("mpw-once", bindings));
    assert.equal(res.status, 202);
    const view = await settled("mpw-once");
    assert.equal(view.state, "succeeded");
    assert.deepEqual(view.steps.map((step: any) => step.nodeType), ["mpw.enhance", "image.generate"]);
    assert.equal(enhanceCalls, 1);
    assert.equal(enhanceInputs[0]!.startsWith(bindings.prompt), true);
    const mpw = stepOf(view, "mpw.enhance");
    assert.equal(mpw.state, "succeeded");
    assert.match(mpw.resultText, /^ENHANCED#1: /);
    assert.equal(renderCalls, 1);
    const snapshot = stepOf(view, "image.generate").clientSnapshot;
    assert.deepEqual(snapshot.mpw, [{ enabled: true, engine: "codex", model: "fake-writer" }], "what the result was made with names the prompt writer");
    assert.match(snapshot.request.prompt, /^ENHANCED#1: /, "the image step's request carries the text the prompt step wrote");
    assert.equal(snapshot.request.mode, "direct", "and the provider is told to use it as it is");
    assert.ok(renderedPrompts.some((body) => body.includes("ENHANCED#1")), "the provider got the enhanced text");
    assert.ok(!renderedPrompts.some((body) => body.includes(bindings.prompt) && !body.includes("ENHANCED#1")), "the provider never got the unwritten prompt alone");
  });

  it("records what the image's sidecar carries today: the user's words under the run, the text the step wrote as prompt, and none of the engine's own input", async () => {
    const bindings = { ...FORM, prompt: fresh("sidecar") };
    await post(form("mpw-sidecar", bindings));
    const view = await settled("mpw-sidecar");
    const filename = stepOf(view, "image.generate").attempts.at(-1).result.filename as string;
    const raw = readFileSync(join(DIR, "generated", `${filename}.json`), "utf8");
    const sidecar = JSON.parse(raw);
    assert.equal(sidecar.run.bindings.prompt, bindings.prompt, "the run block keeps what the user typed");
    // Current server behavior, recorded as it is and not as a ruling on spec 5.5: the text the step wrote (resultText) is in the sidecar as the prompt the image was made from. Whether "internal prompt" in 5.5 covers that text is an open decision; only the engine's own input (instruction, enhanceInput, mpw field, stand-in) is asserted absent below.
    assert.match(sidecar.prompt, /^ENHANCED#\d+: /);
    assert.equal(sidecar.actualPrompt, sidecar.prompt);
    assert.ok(!raw.includes("pending-prompt"), "the engine's stand-in for a text that was not written yet never reaches the file");
    assert.deepEqual(Object.keys(sidecar.run).sort(), ["bindings", "runId", "template", "workflowHash"], "the run block is the origin and nothing else");
    assert.equal(sidecar.run.bindings.mpwEnabled, true);
    assert.ok(!("mpw" in sidecar) && !("enhanceInput" in sidecar), "no field of the writer's call is carried");
  });

  it("a plan prices the text call as text and keeps it out of the spend", async () => {
    const plan = await (await post(form("mpw-plan", { ...FORM, prompt: fresh("plan") }, { dryRun: true }))).json() as any;
    const mpw = stepOf(plan, "mpw.enhance");
    assert.equal(mpw.estimate.unit, "text");
    assert.equal(mpw.lane.billing, "subscription");
    const image = stepOf(plan, "image.generate");
    assert.equal(image.estimate.unit, "images");
    assert.equal(plan.summary.estimate.byUnit.text, 1, "the text call is counted in its own unit");
    assert.equal(plan.summary.estimate.spend, 1, "only the image counts toward the spend cap");
    assert.equal(enhanceCalls, 0, "planning writes nothing");
  });

  it("is not asked again for the same input: the earlier text is taken, the image is generated again", async () => {
    const bindings = { ...FORM, prompt: fresh("again") };
    await post(form("mpw-first", bindings));
    await settled("mpw-first");
    assert.equal(enhanceCalls, 1);
    const again = await post(form("mpw-second", bindings));
    assert.equal(again.status, 202);
    const view = await settled("mpw-second");
    assert.equal(view.state, "succeeded");
    assert.equal(enhanceCalls, 1, "the text of the first run was taken");
    const mpw = stepOf(view, "mpw.enhance");
    assert.equal(mpw.disposition, "reuse");
    assert.match(mpw.resultText, /^ENHANCED#1: /);
    assert.equal(renderCalls, 2, "the image was generated again");
  });

  it("is asked again when upstreamReuse is never", async () => {
    const bindings = { ...FORM, prompt: fresh("never") };
    await post(form("mpw-never-1", bindings));
    await settled("mpw-never-1");
    await post(form("mpw-never-2", bindings, { upstreamReuse: "never" }));
    const view = await settled("mpw-never-2");
    assert.equal(enhanceCalls, 2);
    assert.match(stepOf(view, "mpw.enhance").resultText, /^ENHANCED#2: /);
  });

  it("is asked again when what it starts from changed", async () => {
    await post(form("mpw-change-1", { ...FORM, prompt: fresh("change") }));
    await settled("mpw-change-1");
    await post(form("mpw-change-2", { ...FORM, prompt: "a quarry at noon" }));
    await settled("mpw-change-2");
    assert.equal(enhanceCalls, 2);
    assert.ok(enhanceInputs[1]!.startsWith("a quarry at noon"));
  });

  it("is left out when the form turns it off: one step, no call", async () => {
    await post(form("mpw-off", { ...FORM, prompt: fresh("off"), mpwEnabled: false }));
    const view = await settled("mpw-off");
    assert.deepEqual(view.steps.map((step: any) => step.nodeType), ["image.generate"]);
    assert.equal(enhanceCalls, 0);
    assert.equal(renderCalls, 1);
  });

  it("a failed prompt step fails the run, sends no image and does not hold the node", async () => {
    behaviour = "fail";
    const bindings = { ...FORM, prompt: fresh("fail") };
    await post(form("mpw-fail", bindings));
    const view = await settled("mpw-fail");
    assert.equal(view.state, "failed");
    const mpw = stepOf(view, "mpw.enhance");
    assert.equal(mpw.state, "failed");
    assert.ok(mpw.attempts[0].reason, "the reason is recorded");
    assert.equal(stepOf(view, "image.generate").state, "skipped");
    assert.equal(renderCalls, 0, "no image was generated without the text");
    // Nothing is in doubt: asking again is allowed without a decision.
    behaviour = "write";
    const retry = await post(form("mpw-fail-retry", bindings));
    assert.equal(retry.status, 202);
    assert.equal((await settled("mpw-fail-retry")).state, "succeeded");
  });

  it("canceling while the text is being written ends the run without an image", async () => {
    behaviour = "hang";
    const bindings = { ...FORM, prompt: fresh("cancel") };
    const accepted = await (await post(form("mpw-cancel", bindings))).json() as any;
    const deadline = Date.now() + 5000;
    while (enhanceCalls === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(enhanceCalls, 1);
    const cancel = await fetch(`${base}/api/runs/${accepted.runId}/cancel`, { method: "POST" });
    assert.equal(cancel.status, 200);
    const view = await settled("mpw-cancel");
    assert.equal(view.state, "canceled");
    assert.equal(renderCalls, 0);
    behaviour = "write";
    const retry = await post(form("mpw-cancel-retry", bindings));
    assert.equal(retry.status, 202, "a canceled prompt call holds nothing");
  });

  it("a doubtful image holds the wish even though the prompt writer would write something else next time", async () => {
    const bindings = { ...FORM, prompt: fresh("wish") };
    renderMode = "drop";
    const accepted = await (await post(form("mpw-wish-1", bindings))).json() as any;
    const first = await settled("mpw-wish-1");
    assert.equal(first.state, "unknown");
    assert.equal(enhanceCalls, 1);
    const held = stepOf(first, "image.generate").attempts[0].attemptId;
    renderMode = "ok";
    const renders = renderCalls;
    // A new text would be asked for (upstreamReuse never), so the image's input would differ; the wish is the same, and it is held.
    const enhancedBefore = enhanceCalls;
    const again = await post(form("mpw-wish-2", bindings, { upstreamReuse: "never" }));
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as any).error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(renderCalls, renders, "no image was sent again without the user's decision");
    assert.equal(enhanceCalls, enhancedBefore, "and the prompt writer was not asked either: the refusal comes before any step runs");
    assert.ok(held && accepted.runId);
    // Naming the attempt is the decision.
    const sup = await post(form("mpw-wish-3", bindings, { upstreamReuse: "never", supersedesAttemptId: held }));
    assert.equal(sup.status, 202);
    assert.equal((await settled("mpw-wish-3")).state, "succeeded");
    assert.equal(renderCalls, renders + 1);
  });

  it("answers a repeated submission from the ledger even though the plan has changed since (the text is there now)", async () => {
    const bindings = { ...FORM, prompt: fresh("retry") };
    const dry = await (await post(form("mpw-retry", bindings, { dryRun: true }))).json() as any;
    const first = await post(form("mpw-retry", bindings, { expectedPlanHash: dry.planHash }));
    assert.equal(first.status, 202);
    await settled("mpw-retry");
    assert.equal(enhanceCalls, 1);
    const afterRun = await (await post(form("mpw-retry-peek", bindings, { dryRun: true }))).json() as any;
    assert.notEqual(afterRun.planHash, dry.planHash, "the earlier text is a reuse candidate now: the plan is not the one that was confirmed");
    const again = await post(form("mpw-retry", bindings, { expectedPlanHash: dry.planHash }));
    const body = await again.json() as any;
    assert.equal(again.status, 200, JSON.stringify(body).slice(0, 200));
    assert.equal(body.deduplicated, true);
    assert.equal(enhanceCalls, 1);
    assert.equal(renderCalls, 1, "a retry sends nothing");
    // A different request under the same id is still a conflict, and a new request with a stale hash is still refused.
    const other = await post(form("mpw-retry", { ...bindings, prompt: fresh("other") }, { expectedPlanHash: dry.planHash }));
    assert.equal(other.status, 409);
    const stale = await post(form("mpw-retry-new", bindings, { expectedPlanHash: dry.planHash }));
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as any).error.code, "PLAN_CHANGED");
  });

  it("a prompt call the app stopped in the middle of is failed on restart and holds nothing", async () => {
    behaviour = "hang";
    const bindings = { ...FORM, prompt: fresh("restart") };
    const accepted = await (await post(form("mpw-restart", bindings))).json() as any;
    const deadline = Date.now() + 5000;
    while (enhanceCalls === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    const core = getRunCore();
    const attempt = ledger.listAttempts(core.db, { runId: accepted.runId }).find((entry) => entry.provider.startsWith("mpw:"))!;
    assert.equal(attempt.status, "submitting");
    // The process that owned it is gone: another instance wrote it.
    core.db.prepare("UPDATE attempts SET owner_instance = 'a-process-that-died' WHERE run_id = ?").run(accepted.runId);
    await core.recover();
    const closed = ledger.getAttempt(core.db, attempt.id)!;
    assert.equal(closed.status, "failed");
    assert.equal(closed.reasonCode, "ENGINE_RESTARTED_DURING_TEXT_CALL");
    const image = ledger.listAttempts(core.db, { runId: accepted.runId }).find((entry) => !entry.provider.startsWith("mpw:"))!;
    assert.equal(image.status, "failed", "the image step that waited for the text never ran");
    assert.equal(image.reasonCode, "ENGINE_INTERRUPTED_BEFORE_SUBMIT");
    behaviour = "write";
    const retry = await post(form("mpw-restart-retry", bindings, { upstreamReuse: "never" }));
    assert.equal(retry.status, 202, "nothing is in doubt about a text call");
    assert.equal((await settled("mpw-restart-retry")).state, "succeeded");
    // The call the dead process left hanging is let go.
    await fetch(`${base}/api/runs/${accepted.runId}/cancel`, { method: "POST" });
  });
});
