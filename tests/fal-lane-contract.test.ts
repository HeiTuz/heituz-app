import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { falBody, falSetup, runFal, receiptOf, type FalSetup } from "./_falHarness.ts";
import { isolationEnv } from "./_isolatedEnv.ts";
import { config } from "../config.ts";
import { classifyDispatchError } from "../lib/engine/classify.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { downloadFailure, jobFailure, lookupFailure, submissionFailure } from "../lib/fal/failure.ts";
import { falLookupDriver, sidecarSourceOfAttempt } from "../lib/fal/lookup.ts";
import { createDbFalReceiptStore } from "../lib/fal/receipt.ts";
import { falSettingsOf } from "../lib/fal/runtime.ts";
import { FalError, FalHttpError } from "../lib/fal/types.ts";
import { sidecarMetaOf } from "../lib/engine/sidecar.ts";

/** The lane as the rest of the app sees it: its capability facts, how each kind of failure is classified, and that a look-up writes what a run writes. */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });
async function setup(options: Parameters<typeof falSetup>[0] = {}) {
  const made = await falSetup(options);
  setups.push(made);
  return made;
}

test("the lane's capability facts: credits, reconcilable, not cancellable, ratio-only, and the app's reference cap holds it", () => {
  const list = buildServerModelCapabilities(config.limits.maxRefCount);
  const fal = list.capabilities.filter((entry) => entry.lane === "fal");
  assert.deepEqual(fal.map((entry) => entry.model), ["seedream-5-5"]);
  // The model's own limit is the cloud job's (shared/cloud/jobs.ts images.max(10)), held to the app's default cap of 16.
  const own: Record<string, number> = { "seedream-5-5": 10 };
  for (const entry of fal) {
    assert.deepEqual([entry.billing, entry.supportsReconcile, entry.supportsCancel, entry.outputSize], ["credits", true, false, "ratio-only"], entry.model);
    assert.deepEqual(entry.referenceLimits, { image: own[entry.model], edit: own[entry.model], video: 0 }, `${entry.model}: min(its endpoint's limit, the app's default 16)`);
    assert.deepEqual(entry.operations, { generate: true, edit: true, mask: false, streaming: false });
    assert.deepEqual(entry.options, { fields: ["size", "quality", "format"], sizeContract: "ratio-mapped" });
  }
  for (const lowered of buildServerModelCapabilities(5).capabilities.filter((entry) => entry.lane === "fal")) {
    assert.deepEqual(lowered.referenceLimits, { image: 5, edit: 5, video: 0 }, `${lowered.model}: a lower app cap holds the lane`);
  }
  for (const raised of buildServerModelCapabilities(40).capabilities.filter((entry) => entry.lane === "fal")) {
    assert.equal(raised.referenceLimits.image, own[raised.model], `${raised.model}: raising the app's cap never promises more than the endpoint takes`);
  }
});

test("the provider types generated for the UI are current", () => {
  const result = spawnSync(process.execPath, ["scripts/generate-provider-types.mjs", "--check"], { cwd: process.cwd(), env: { ...isolationEnv(), PATH: process.env.PATH ?? "" }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

const ctxSubmitted = { canceled: false, hasTaskId: false, supportsReconcile: true, submitted: true };
const ctxAccepted = { ...ctxSubmitted, hasTaskId: true };

test("every row of the classification table, through the engine's classifier", () => {
  const http = (status: number, detail = "") => new FalHttpError(status, "submit", detail);
  const post: Array<[string, unknown, string, string]> = [
    ["POST 400", http(400), "failed", "FAL_SUBMISSION_REJECTED"], ["POST 404", http(404), "failed", "FAL_SUBMISSION_REJECTED"],
    ["POST 405", http(405), "failed", "FAL_SUBMISSION_REJECTED"], ["POST 413", http(413), "failed", "FAL_SUBMISSION_REJECTED"],
    ["POST 422", http(422), "failed", "FAL_SUBMISSION_REJECTED"], ["POST 401", http(401), "failed", "FAL_AUTH_REJECTED"], ["POST 403", http(403), "failed", "FAL_AUTH_REJECTED"],
    ["POST 429", http(429), "failed", "FAL_RATE_LIMITED"], ["POST locked", http(403, "account locked"), "failed", "FAL_ACCOUNT_LOCKED"], ["POST 402", http(402), "failed", "FAL_ACCOUNT_LOCKED"],
    ["POST 408", http(408), "unknown", "FAL_SUBMISSION_UNKNOWN"], ["POST 499", http(499), "unknown", "FAL_SUBMISSION_UNKNOWN"], ["POST 418", http(418), "unknown", "FAL_SUBMISSION_UNKNOWN"],
    ["POST 500", http(500), "unknown", "FAL_SUBMISSION_UNKNOWN"], ["POST 503", http(503), "unknown", "FAL_SUBMISSION_UNKNOWN"], ["POST 522", http(522), "unknown", "FAL_SUBMISSION_UNKNOWN"],
    ["POST network", new TypeError("fetch failed"), "unknown", "FAL_SUBMISSION_UNKNOWN"],
    ["POST timeout", Object.assign(new Error("timed out"), { name: "TimeoutError" }), "unknown", "FAL_SUBMISSION_UNKNOWN"],
  ];
  for (const [name, error, state, code] of post) {
    const classified = classifyDispatchError(submissionFailure(error), ctxSubmitted);
    assert.deepEqual([classified.state, classified.code, classified.resumable], [state, code, false], name);
  }
  for (const type of ["runner_server_error", "internal_error", "request_timeout", "startup_timeout", "runner_incomplete_response", "bad_request", "content_policy_violation", "client_cancelled", "client_disconnected"]) {
    const verdict = jobFailure({ errorType: type, error: "x" });
    const classified = classifyDispatchError(verdict.error, ctxAccepted);
    assert.equal(classified.state, "failed", type);
    assert.equal(classified.resumable, false, type);
    // A job verdict never carries an HTTP status, so the engine's "every 5xx is unknown" rule cannot see it; and even one that did is still failed.
    assert.equal("status" in verdict.error, false);
    assert.equal(classifyDispatchError(Object.assign(verdict.error, { status: 503 }), ctxAccepted).state, "failed", `${type} with a 5xx attached`);
  }
  // An error type nobody has classified is not guessed to be a refusal that releases the node: unknown, final, held.
  const unseen = jobFailure({ errorType: "unseen", error: "x" });
  const unseenClassified = classifyDispatchError(unseen.error, ctxAccepted);
  assert.deepEqual([unseenClassified.state, unseenClassified.code, unseenClassified.resumable, unseen.charge], ["unknown", "FAL_TASK_FAILED_OTHER", false, "unknown"]);
  assert.equal("status" in unseen.error, false);
  const retention = { expiryGraceMs: config.fal.expiryGraceMs, recordRetentionMs: config.fal.recordRetentionMs };
  const receipt = { submittedAt: 1_000, lifecycleSeconds: 100, firstCompletedAt: 2_000 };
  const lookups: Array<[string, FalError, string]> = [
    ["status 404", lookupFailure(new FalHttpError(404, "status"), receipt, 5_000, retention), "FAL_TASK_NOT_FOUND"],
    ["status 404, derived address", lookupFailure(new FalHttpError(404, "status"), { ...receipt, urlsDerived: true }, 5_000, retention), "FAL_LOOKUP_URL_UNAVAILABLE"],
    ["status 401", lookupFailure(new FalHttpError(401, "status"), receipt, 5_000, retention), "FAL_LOOKUP_UNAUTHORIZED"],
    ["status 403", lookupFailure(new FalHttpError(403, "result"), receipt, 5_000, retention), "FAL_LOOKUP_UNAUTHORIZED"],
    ["status 500", lookupFailure(new FalHttpError(500, "status"), receipt, 5_000, retention), "FAL_LOOKUP_UNAVAILABLE"],
    ["network", lookupFailure(new TypeError("fetch failed"), receipt, 5_000, retention), "FAL_LOOKUP_UNAVAILABLE"],
    ["file 500", downloadFailure(new FalHttpError(500, "download"), receipt, 5_000, retention), "FAL_DOWNLOAD_FAILED"],
    ["file 404 inside the window", downloadFailure(new FalHttpError(404, "download"), receipt, 2_000 + 100_000, retention), "FAL_DOWNLOAD_FAILED"],
  ];
  for (const [name, error, code] of lookups) {
    const classified = classifyDispatchError(error, ctxAccepted);
    assert.deepEqual([classified.state, classified.code, classified.resumable], ["unknown", code, true], `${name}: parked, looked up again`);
  }
  const expired: Array<[string, FalError, string]> = [
    ["file gone", downloadFailure(new FalHttpError(403, "download"), receipt, 2_000 + 100_000 + retention.expiryGraceMs + 1, retention), "FAL_RESULT_EXPIRED"],
    ["record gone", lookupFailure(new FalHttpError(410, "result"), receipt, 1_000 + retention.recordRetentionMs + 1, retention), "FAL_RESULT_RECORD_EXPIRED"],
  ];
  for (const [name, error, code] of expired) {
    const classified = classifyDispatchError(error, ctxAccepted);
    assert.deepEqual([classified.state, classified.code, classified.resumable], ["unknown", code, false], `${name}: unknown for good`);
  }
});

test("without lookup:false an expired attempt would be parked for another look-up for ever (the guard is what ends it)", () => {
  const expired = downloadFailure(new FalHttpError(404, "download"), { submittedAt: 0, lifecycleSeconds: 1, firstCompletedAt: 0 }, 10_000_000, { expiryGraceMs: 0, recordRetentionMs: 1 });
  assert.equal(expired.lookup, false);
  const withoutGuard = Object.assign(new FalError(expired.code, expired.message, { outcome: "unknown" }));
  assert.equal(classifyDispatchError(withoutGuard, ctxAccepted).resumable, true);
  assert.equal(classifyDispatchError(expired, ctxAccepted).resumable, false);
});

test("a look-up writes the same sidecar the run wrote, apart from the clock", async () => {
  const s = await setup();
  const { attempt } = await runFal(s.fx, s.session(), "fal-sidecar-same");
  assert.equal(attempt!.status, "succeeded");
  const written = JSON.parse(await readFile(join(s.fx.generatedDir, (await readdir(s.fx.generatedDir)).find((name) => name.endsWith(".json"))!), "utf8"));
  const receipts = createDbFalReceiptStore();
  const driver = falLookupDriver({ core: s.fx.core, attempt: attempt!, receipts, port: s.fake.port(), settings: falSettingsOf(s.fx.ctx), timeoutMs: 5000 });
  const kept: string[] = [];
  const rebuilt = await driver.dispatch({ signal: new AbortController().signal, accepted: () => {}, resume: true, taskId: attempt!.providerTaskId,
    publish: async () => null, keep: async (item) => { kept.push(item.ext); } });
  const strip = (meta: Record<string, unknown>) => { const { createdAt, createdAtIso, elapsed, ...rest } = meta; void createdAt; void createdAtIso; void elapsed; return rest; };
  // The commit measures the stored image and adds its width and height to every sidecar, whichever path produced the result.
  const { width, height, ...writtenRest } = strip(written);
  assert.deepEqual([width, height], [4, 4]);
  assert.deepEqual(strip(rebuilt.meta), writtenRest);
  assert.deepEqual(kept, ["png"]);
  const source = sidecarSourceOfAttempt(attempt!, receiptOf(attempt!.id)!);
  assert.equal(sidecarMetaOf(source, { revisedPrompt: null, resultFormat: "png", elapsed: 0, usage: null, webSearchCalls: 0 }, {}).prompt, "a blue square");
});

test("what the lane cannot take is refused before anything is sent", async () => {
  const s = await setup();
  const submit = (extra: Record<string, unknown>) => s.fx.modules.submit.submitNodeRun({ ctx: s.fx.ctx, core: s.fx.core, requestId: `fal-refuse-${Math.random().toString(16).slice(2)}`,
    body: falBody(extra) as never, graph: null });
  const code = (outcome: Awaited<ReturnType<typeof submit>>) => (outcome as { rejection?: { body: { code?: string; error?: { code?: string } } } }).rejection?.body.code
    ?? (outcome as { rejection?: { body: { error?: { code?: string } } } }).rejection?.body.error?.code;
  assert.equal(code(await submit({ n: 2 })), "FAL_COUNT_UNSUPPORTED");
  assert.equal(code(await submit({ size: "fal:99:1:1K" })), "FAL_SIZE_INVALID");
  assert.equal(code(await submit({ size: "1536x1024" })), "FAL_SIZE_INVALID");
  assert.equal(code(await submit({ model: "flux-9000" })), "FAL_MODEL_INVALID");
  const bare = await s.fx.modules.submit.submitNodeRun({ ctx: { ...s.fx.ctx, falPort: undefined } as never, core: s.fx.core, requestId: "fal-refuse-nokey", body: falBody() as never, graph: null });
  assert.equal(code(bare), "FAL_NOT_CONFIGURED");
  assert.equal(s.fake.posts.length, 0, "not one request reached the queue");
});

test("the classic routes refuse fal with the lane's own code instead of another lane's message", async () => {
  const { runGeneratePipeline } = await import("../lib/generatePipeline.ts");
  const s = await setup();
  const answers: Array<{ status: number; body: Record<string, unknown> }> = [];
  const res = { headersSent: false, writableEnded: false, status(code: number) { (res as { code?: number }).code = code; return res; },
    json(body: Record<string, unknown>) { answers.push({ status: (res as { code?: number }).code ?? 200, body }); res.writableEnded = true; return res; },
    setHeader() { return res; }, writeHead() { return res; }, write() { return true; }, end() { return res; }, on() { return res; }, once() { return res; } };
  const req = { body: { prompt: "p", provider: "fal", model: "seedream-5-5", size: "fal:1:1:1K", requestId: "fal-classic" }, id: "fal-classic", get: () => undefined, on() { return req; }, once() { return req; } };
  await runGeneratePipeline(req as never, res as never, s.fx.ctx);
  assert.equal(answers[0]?.status, 400);
  assert.equal(answers[0]?.body.code, "FAL_SURFACE_UNSUPPORTED");
  assert.equal(s.fake.posts.length, 0);
});
