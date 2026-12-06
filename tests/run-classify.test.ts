import assert from "node:assert/strict";
import { after, test } from "node:test";
import { classifyDispatchError } from "../lib/engine/classify.ts";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";

/**
 * "failed" means the provider looked at the request and turned it away, so nothing was made or
 * billed and trying again cannot pay twice. A status that does not say so - above all every 5xx,
 * where a gateway is speaking for an origin that may have finished the work - is unknown.
 */

const context = { canceled: false, hasTaskId: false, supportsReconcile: false, submitted: true };
const classify = (status: number, extra: Record<string, unknown> = {}) =>
  classifyDispatchError(Object.assign(new Error(`HTTP ${status}`), { status, ...extra }), context).state;

test("a 4xx that says the request was refused is failed", () => {
  for (const status of [400, 401, 402, 403, 404, 405, 409, 410, 413, 415, 422, 429, 431, 451]) {
    assert.equal(classify(status), "failed", String(status));
  }
});

test("every 5xx is unknown: 500, 502, 503, 504 and Cloudflare's 520-524 alike", () => {
  for (const status of [500, 501, 502, 503, 504, 507, 520, 521, 522, 523, 524, 525, 526, 530, 599]) {
    assert.equal(classify(status), "unknown", String(status));
  }
});

test("408 and a 4xx that does not say 'refused' are unknown too", () => {
  for (const status of [408, 418, 425, 499]) assert.equal(classify(status), "unknown", String(status));
});

test("a gateway error does not become 'failed' because it carries a message about the request", () => {
  assert.equal(classify(502, { code: "UPSTREAM_ERROR" }), "unknown");
  assert.equal(classify(503, { code: "invalid_request" }), "unknown");
});

test("the reconcile hint survives: an unknown with a task id on a lane that can be asked is resumable", () => {
  const result = classifyDispatchError(Object.assign(new Error("bad gateway"), { status: 502 }), { ...context, hasTaskId: true, supportsReconcile: true });
  assert.deepEqual([result.state, result.resumable], ["unknown", true]);
  assert.equal(classifyDispatchError(Object.assign(new Error("bad request"), { status: 400 }), { ...context, hasTaskId: true, supportsReconcile: true }).resumable, false);
});

test("an adapter that says outright what happened is believed, and a cancel is a cancel", () => {
  assert.equal(classify(503, { outcome: "failed" }), "failed");
  assert.equal(classify(400, { outcome: "unknown" }), "unknown");
});

test("a cancel is canceled only if the request was never submitted; after that it is unknown, and resumable when a task id exists", () => {
  const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
  assert.equal(classifyDispatchError(new Error("x"), { ...context, canceled: true, submitted: false }).state, "canceled");
  const after = classifyDispatchError(abort, { ...context, canceled: true });
  assert.deepEqual([after.state, after.code, after.resumable], ["unknown", "CANCELED_AFTER_SUBMIT", false]);
  const withTask = classifyDispatchError(abort, { ...context, canceled: true, hasTaskId: true, supportsReconcile: true });
  assert.deepEqual([withTask.state, withTask.code, withTask.resumable], ["unknown", "CANCELED_AFTER_SUBMIT", true]);
  assert.equal(classifyDispatchError(abort, { ...context, canceled: true, hasTaskId: true, supportsReconcile: false }).resumable, false, "a task id on a lane that cannot be asked is no lookup");
  // The cancel error itself, with the flag not yet set, is judged the same way.
  assert.equal(classifyDispatchError(Object.assign(new Error("c"), { code: "GENERATION_CANCELED" }), { ...context, submitted: false }).state, "canceled");
  assert.equal(classifyDispatchError(Object.assign(new Error("c"), { code: "GENERATION_CANCELED" }), context).state, "unknown");
  // The provider's own definite refusal is believed even if the user also pressed cancel: nothing was produced.
  assert.equal(classifyDispatchError(Object.assign(new Error("bad"), { status: 400 }), { ...context, canceled: true }).state, "failed");
  assert.equal(classifyDispatchError(Object.assign(new Error("bad"), { status: 502 }), { ...context, canceled: true }).state, "unknown", "a gateway error says nothing, so the cancel verdict applies");
});

test("codes that name a definite refusal or an unknown outcome keep their meaning whatever the status says", () => {
  assert.equal(classify(500, { code: "API_KEY_REQUIRED" }), "failed");
  assert.equal(classify(200, { code: "PROVIDER_RECEIPT_LOST" }), "unknown");
  assert.equal(classify(400, { code: "NETWORK_FAILED" }), "unknown");
});

test("an error with no status and no known code stays unknown", () => {
  assert.equal(classifyDispatchError(new Error("something odd"), context).state, "unknown");
  assert.equal(classifyDispatchError(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }), context).state, "unknown");
});

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

test("end to end: a 503 from the provider leaves the attempt unknown and the node held; a 429 leaves it failed and the node free", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session();
  const submit = (requestId: string, status: number, code: string) => {
    fx.fake.behavior = { kind: "reject", status, code };
    return fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId,
      body: { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
      graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  };
  const driveIt = (attemptId: string) => fx.core.drive({ attemptId, driver: fx.fake.driver("p"), signal: new AbortController().signal,
    isCanceled: () => false, generatedDir: fx.generatedDir });
  const hold = () => fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId);

  const refused = await submit("req-429", 429, "rate_limited");
  assert.equal(refused.kind, "created");
  const refusedId = (refused as Extract<typeof refused, { kind: "created" }>).attempt!.id;
  await driveIt(refusedId);
  assert.equal(fx.modules.ledger.getAttempt(fx.core.db, refusedId)!.status, "failed");
  assert.equal(hold(), null, "a refused request can simply be tried again");

  const gateway = await submit("req-503", 503, "service_unavailable");
  assert.equal(gateway.kind, "created");
  const gatewayId = (gateway as Extract<typeof gateway, { kind: "created" }>).attempt!.id;
  await driveIt(gatewayId);
  assert.equal(fx.modules.ledger.getAttempt(fx.core.db, gatewayId)!.status, "unknown");
  assert.deepEqual([hold()?.kind, hold()?.attemptId], ["uncertain", gatewayId]);
  assert.equal((await submit("req-after-503", 400, "x")).kind, "uncertain", "the 503 may have been billed, so a plain retry is refused");
});

test("an error the cancel caused is not a refusal, however the transport wrapped it", () => {
  // The oauth/api transports raise their own code (a definite one) with the cancel as the cause.
  const wrapped = () => Object.assign(new Error("Generation canceled"), { code: "INVALID_REQUEST", status: 499, cause: { code: "GENERATION_CANCELED" } });
  const after = classifyDispatchError(wrapped(), { ...context, canceled: true, submitted: true });
  assert.deepEqual([after.state, after.code], ["unknown", "CANCELED_AFTER_SUBMIT"]);
  const before = classifyDispatchError(wrapped(), { ...context, canceled: true, submitted: false });
  assert.equal(before.state, "canceled");
  // Without a cancel it is still judged by what it says.
  assert.equal(classifyDispatchError(Object.assign(new Error("bad request"), { code: "INVALID_REQUEST", status: 400 }), { ...context, canceled: true }).state, "failed");
});
