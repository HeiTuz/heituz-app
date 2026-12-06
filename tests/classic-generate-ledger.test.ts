import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";

/**
 * /api/generate runs through the execution ledger (P4c). Each image asked for is its own attempt; the request's intent
 * (what is asked for, not who asks or how many) is what an unfinished earlier attempt holds back; a repeat of a request is
 * answered from the ledger. Every case counts the provider's render calls: nothing here may pay twice.
 */

let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
before(async () => { h = await startHarness("classic-ledger"); app = await startClassicApp(h); });
after(async () => { await app.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

let counter = 0;
const rid = (tag: string) => `cg-${tag}-${++counter}`;
const prompt = (tag: string) => `classic ledger ${tag} ${counter}`;

const wait = async (requestId: string) => h.settled(requestId);
const hasEvent = (id: string, event: string) => h.events.some((entry) => entry.jobId === id && entry.event === event);
const eventOf = (id: string, event: string) => h.events.find((entry) => entry.jobId === id && entry.event === event)?.data as any;

describe("a request that succeeds", () => {
  it("is one run with one attempt and a stored result, and answers with the same body as before", async () => {
    const id = rid("ok");
    const response = await app.generate({ prompt: prompt("ok"), requestId: id });
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { requestId: id, async: true });
    const done = await h.waitFor(id, "done");
    const view = await wait(id);
    assert.equal(view.state, "succeeded");
    assert.equal(view.source, "direct");
    assert.deepEqual(view.steps.map((step: any) => step.nodeType), ["image.generate"], "a generate request is the same step type a graph node or the form runs");
    assert.equal(h.state.renderCalls, 1);
    const body = done.data as any;
    assert.match(body.filename, /\.png$/);
    assert.equal(body.requestId, id);
    assert.equal(view.steps[0].attempts[0].result.filename, body.filename);
    const sidecar = JSON.parse(await readFile(join(h.dir, "generated", `${body.filename}.json`), "utf8"));
    assert.equal(sidecar.kind, "classic");
    assert.equal(sidecar.requestId, id);
  });

  it("n images are n steps, each its own attempt and file", async () => {
    const id = rid("n");
    await app.generate({ prompt: prompt("n"), requestId: id, n: 2 });
    const done = (await h.waitFor(id, "done")).data as any;
    const view = await wait(id);
    assert.equal(view.state, "succeeded");
    assert.equal(done.images.length, 2);
    assert.equal(view.steps.length, 2);
    assert.deepEqual(view.steps.map((step: any) => step.requestId), [id, `${id}.1`]);
    assert.equal(new Set(done.images.map((image: any) => image.filename)).size, 2);
    assert.equal(h.state.renderCalls, 2);
  });
});

describe("a request the provider refuses", () => {
  it("is failed, holds nothing, and the same request can be made again", async () => {
    h.script("reject");
    const first = rid("refused");
    const body = prompt("refused");
    await app.generate({ prompt: body, requestId: first });
    const error = (await h.waitFor(first, "error")).data as any;
    assert.equal(error.outcome, undefined, "a refusal is not in doubt");
    assert.equal((await wait(first)).state, "failed");
    const again = rid("refused");
    assert.equal((await app.generate({ prompt: body, requestId: again })).status, 202);
    await h.waitFor(again, "done");
    assert.equal(h.state.renderCalls, 2);
  });
});

describe("a request whose answer was lost", () => {
  it("is unknown, offers no retry, and a new request for the same intent is refused with no provider call", async () => {
    h.script("drop");
    const text = prompt("lost");
    const first = rid("lost");
    await app.generate({ prompt: text, requestId: first });
    const error = (await h.waitFor(first, "error")).data as any;
    assert.equal(error.outcome, "unknown");
    assert.match(error.attemptId, /^att_/);
    const view = await wait(first);
    assert.equal(view.state, "unknown");
    assert.equal(view.steps[0].attempts[0].state, "unknown");
    const calls = h.state.renderCalls;
    const retry = await app.generate({ prompt: text, requestId: rid("lost") });
    assert.equal(retry.status, 409);
    const refusal = await retry.json();
    assert.equal(refusal.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.details.attemptId, error.attemptId);
    assert.equal(refusal.details.requestId, first);
    assert.equal(h.state.renderCalls, calls, "a refused request sends nothing");
  });

  it("holds the intent, not the screen: another prompt, and the same prompt asked as a different count, are separate", async () => {
    h.script("drop");
    const text = prompt("scope");
    const first = rid("scope");
    await app.generate({ prompt: text, requestId: first });
    await h.waitFor(first, "error");
    await wait(first);
    const otherId = rid("scope");
    const other = await app.generate({ prompt: `${text} changed`, requestId: otherId });
    assert.equal(other.status, 202, "a different prompt is a different wish");
    await h.waitFor(otherId, "done");
    const count = await app.generate({ prompt: text, n: 2, requestId: rid("scope") });
    assert.equal(count.status, 409, "the count is not part of the intent: it is still the wish that may have been paid for");
  });

  it("the same request id again is the same request: it answers with the stored outcome and sends nothing", async () => {
    h.script("drop");
    const id = rid("same");
    const text = prompt("same");
    await app.generate({ prompt: text, requestId: id });
    await h.waitFor(id, "error");
    await wait(id);
    const calls = h.state.renderCalls;
    const again = await app.generate({ prompt: text, requestId: id });
    assert.equal(again.status, 200);
    const body = await again.json();
    assert.deepEqual([body.deduplicated, body.ok, body.state, body.outcome], [true, false, "unknown", "unknown"]);
    assert.equal(h.state.renderCalls, calls);
    const other = await app.generate({ prompt: `${text} different`, requestId: id });
    assert.equal(other.status, 409);
    assert.equal((await other.json()).code, "REQUEST_ID_CONFLICT");
  });

  it("generating anew, naming the attempt, sends exactly one call; its success releases the hold", async () => {
    h.script("drop");
    const text = prompt("anew");
    const first = rid("anew");
    await app.generate({ prompt: text, requestId: first });
    const error = (await h.waitFor(first, "error")).data as any;
    await wait(first);
    const calls = h.state.renderCalls;
    const second = rid("anew");
    const anew = await app.generate({ prompt: text, requestId: second, supersedesAttemptIds: [error.attemptId] });
    assert.equal(anew.status, 202);
    await h.waitFor(second, "done");
    assert.equal(h.state.renderCalls, calls + 1);
    const view = await wait(second);
    assert.equal(view.steps[0].attempts[0].supersedes, error.attemptId);
    const third = rid("anew");
    assert.equal((await app.generate({ prompt: text, requestId: third })).status, 202, "the wish has its result now");
    await h.waitFor(third, "done");
  });

  it("a superseder that is refused in turn does not free the first one", async () => {
    h.script("drop", "reject");
    const text = prompt("chain");
    const first = rid("chain");
    await app.generate({ prompt: text, requestId: first });
    const error = (await h.waitFor(first, "error")).data as any;
    await wait(first);
    const second = rid("chain");
    await app.generate({ prompt: text, requestId: second, supersedesAttemptIds: [error.attemptId] });
    await h.waitFor(second, "error");
    assert.equal((await wait(second)).state, "failed");
    const calls = h.state.renderCalls;
    const third = await app.generate({ prompt: text, requestId: rid("chain") });
    assert.equal(third.status, 409, "the first attempt still may have been billed");
    assert.equal(h.state.renderCalls, calls);
  });
});

describe("a decision over an attempt in doubt", () => {
  it("accepts one more call: while it is running, naming the same attempt again sends nothing", async () => {
    h.script("drop", "hold");
    const text = prompt("running");
    const first = rid("running");
    await app.generate({ prompt: text, requestId: first });
    const error = (await h.waitFor(first, "error")).data as any;
    await wait(first);
    const second = rid("running");
    assert.equal((await app.generate({ prompt: text, requestId: second, supersedesAttemptIds: [error.attemptId] })).status, 202);
    for (let i = 0; i < 300 && h.state.renderCalls < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.state.renderCalls, 2, "the decision's one call is out");
    const third = await app.generate({ prompt: text, requestId: rid("running"), supersedesAttemptIds: [error.attemptId] });
    assert.equal(third.status, 409);
    const refusal = await third.json();
    assert.equal(refusal.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.details.reason, "superseder-running");
    assert.equal(h.state.renderCalls, 2, "no third call while the second is working");
    h.release();
    await h.waitFor(second, "done");
    await wait(second);
    const fourth = rid("running");
    assert.equal((await app.generate({ prompt: text, requestId: fourth })).status, 202, "its success releases the wish");
    await h.waitFor(fourth, "done");
  });

  it("over a chain, the newest attempt in doubt is the one to name: the earlier one it replaced is covered by it", async () => {
    h.script("drop", "drop");
    const text = prompt("chain-tip");
    const first = rid("tip");
    await app.generate({ prompt: text, requestId: first });
    const u1 = (await h.waitFor(first, "error")).data as any;
    await wait(first);
    const second = rid("tip");
    await app.generate({ prompt: text, requestId: second, supersedesAttemptIds: [u1.attemptId] });
    const u2 = (await h.waitFor(second, "error")).data as any;
    await wait(second);
    const holds = (await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.prompt === text);
    assert.deepEqual(holds.map((hold: any) => [hold.attemptId, hold.supersedes]).sort(), [[u1.attemptId, null], [u2.attemptId, u1.attemptId]].sort());
    const calls = h.state.renderCalls;
    const unnamed = await app.generate({ prompt: text, requestId: rid("tip"), supersedesAttemptIds: [u1.attemptId] });
    assert.equal(unnamed.status, 409, "the replaced attempt alone does not cover the newer one");
    assert.equal(h.state.renderCalls, calls);
    const third = rid("tip");
    assert.equal((await app.generate({ prompt: text, requestId: third, supersedesAttemptIds: [u2.attemptId] })).status, 202, "one image asked, one attempt named");
    await h.waitFor(third, "done");
    assert.equal(h.state.renderCalls, calls + 1);
    await wait(third);
    assert.deepEqual((await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.prompt === text), [], "the success frees the whole chain");
  });
});

describe("the same wish, asked in different words of the protocol", () => {
  it("leaving out a default and spelling it out is one intent", async () => {
    h.script("drop");
    const text = prompt("defaults");
    const first = rid("defaults");
    await app.generate({ prompt: text, requestId: first, format: "png", moderation: "low" });
    await h.waitFor(first, "error");
    await wait(first);
    const calls = h.state.renderCalls;
    const spelled = await app.generate({ prompt: text, requestId: rid("defaults"), format: undefined, moderation: undefined });
    assert.equal(spelled.status, 409, "the defaults the route applies are the ones that were spelled out");
    assert.equal(h.state.renderCalls, calls);
  });
});

describe("images that are not all there", () => {
  it("n=2 with one lost: the image that came is kept and reported, the other holds the intent", async () => {
    h.script("success", "drop");
    const id = rid("partial");
    const text = prompt("partial");
    await app.generate({ prompt: text, requestId: id, n: 2 });
    const done = (await h.waitFor(id, "done")).data as any;
    assert.equal(done.partial, true);
    assert.equal(done.unresolved.length, 1);
    assert.equal(done.unresolved[0].state, "unknown");
    const view = await wait(id);
    assert.equal(view.state, "unknown");
    assert.deepEqual(view.steps.map((step: any) => step.state).sort(), ["succeeded", "unknown"]);
    const refused = await app.generate({ prompt: text, requestId: rid("partial") });
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).details.holds.length, 1);
    const unknown = view.steps.find((step: any) => step.state === "unknown").attempts[0].attemptId;
    const anewId = rid("partial");
    const anew = await app.generate({ prompt: text, requestId: anewId, supersedesAttemptIds: [unknown] });
    assert.equal(anew.status, 202);
    await h.waitFor(anewId, "done");
  });

  it("two identical requests in progress together are both made, as before", async () => {
    h.script("hold", "hold");
    const text = prompt("twice");
    const a = rid("twice");
    const b = rid("twice");
    assert.equal((await app.generate({ prompt: text, requestId: a })).status, 202);
    assert.equal((await app.generate({ prompt: text, requestId: b })).status, 202);
    for (let i = 0; i < 300 && h.state.renderCalls < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.state.renderCalls, 2);
    h.release();
    await h.waitFor(a, "done");
    await h.waitFor(b, "done");
  });
});

describe("an Idempotency-Key", () => {
  it("names a request in the ledger: the repeat is answered with the stored result and sends nothing", async () => {
    const text = prompt("key");
    const first = rid("key");
    await app.generate({ prompt: text, requestId: first }, { "Idempotency-Key": "ledger-key-1" });
    const done = (await h.waitFor(first, "done")).data as any;
    await wait(first);
    const calls = h.state.renderCalls;
    const repeat = await app.generate({ prompt: text, requestId: rid("key") }, { "Idempotency-Key": "ledger-key-1" });
    assert.equal(repeat.status, 200);
    const body = await repeat.json();
    assert.equal(body.idempotentReplay, true);
    assert.equal(body.ok, true);
    assert.equal(body.filename, done.filename);
    assert.match(body.image, /^data:image\/png;base64,/);
    assert.equal(h.state.renderCalls, calls);
  });

  it("the same key with another request is a conflict, not someone else's image", async () => {
    const first = rid("keyc");
    await app.generate({ prompt: prompt("keyc"), requestId: first }, { "Idempotency-Key": "ledger-key-2" });
    await h.waitFor(first, "done");
    const conflict = await app.generate({ prompt: `${prompt("keyc")} different`, requestId: rid("keyc") }, { "Idempotency-Key": "ledger-key-2" });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "IDEMPOTENCY_KEY_CONFLICT");
  });

  it("is checked before anything else: a malformed key and a header that disagrees with the body are refused", async () => {
    const bad = await app.generate({ prompt: prompt("keyb"), requestId: rid("keyb") }, { "Idempotency-Key": "has spaces" });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, "IDEMPOTENCY_KEY_INVALID");
    const clash = await app.generate({ prompt: prompt("keyb"), requestId: rid("keyb"), idempotencyKey: "from-body" }, { "Idempotency-Key": "from-header" });
    assert.equal(clash.status, 400);
    assert.equal(h.state.renderCalls, 0);
  });

  it("while the first is still running, the repeat points at its job and sends nothing", async () => {
    h.script("hold");
    const first = rid("keyr");
    const text = prompt("keyr");
    await app.generate({ prompt: text, requestId: first }, { "Idempotency-Key": "ledger-key-3" });
    for (let i = 0; i < 300 && h.state.renderCalls < 1; i++) await new Promise((r) => setTimeout(r, 10));
    const repeat = await app.generate({ prompt: text, requestId: rid("keyr") }, { "Idempotency-Key": "ledger-key-3" });
    assert.equal(repeat.status, 202);
    const body = await repeat.json();
    assert.deepEqual([body.requestId, body.idempotentReplay], [first, true]);
    assert.equal(h.state.renderCalls, 1);
    h.release();
    await h.waitFor(first, "done");
  });
});

describe("the stored files", () => {
  it("are the ledger's own: a published image has its sidecar, and no staging file is left behind", async () => {
    const id = rid("files");
    await app.generate({ prompt: prompt("files"), requestId: id });
    const done = (await h.waitFor(id, "done")).data as any;
    await wait(id);
    const files = await readdir(join(h.dir, "generated"));
    assert.ok(files.includes(done.filename));
    assert.ok(files.includes(`${done.filename}.json`));
    assert.deepEqual(files.filter((name) => name.startsWith(".staging-")), []);
    assert.ok(hasEvent(id, "done") && eventOf(id, "done").requestId === id);
  });
});

describe("a database from before the wish was recorded", () => {
  it("still holds a generate request that was in doubt under its old key", async () => {
    h.script("drop");
    const text = prompt("legacy");
    const first = rid("legacy");
    await app.generate({ prompt: text, requestId: first });
    await h.waitFor(first, "error");
    const view = await wait(first);
    assert.equal(view.state, "unknown");
    const db = h.core().db;
    const attempt = h.ledger.listAttempts(db, { runId: view.runId })[0]!;
    // Rewrite the rows the way the previous version left them: the step is named by the request's old intent key and the attempt has no intent hash.
    const { classicIntentKey } = await import("../lib/engine/classic/intent.ts");
    const p = (attempt.requestSnapshot as any).params;
    const legacy = classicIntentKey("generate", { prompt: text, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low", requestId: first, async: true, presetIds: [] },
      { provider: p.provider, model: p.model, imageToolModel: p.imageToolModel, reasoningEffort: p.reasoningEffort, size: p.size, quality: p.quality, format: p.format,
        moderation: p.moderation, mode: p.promptMode, webSearchEnabled: p.webSearchEnabled, backgroundPreset: null, storyboard: false, prompt: p.prompt });
    db.prepare("UPDATE run_steps SET node_id = ? WHERE run_id = ?").run(legacy, view.runId);
    db.prepare("UPDATE attempts SET intent_hash = NULL WHERE id = ?").run(attempt.id);
    assert.deepEqual(h.ledger.findIntentHolds(db, h.ledger.DIRECT_SCOPE, attempt.inputHash), [], "the wish no longer names it");
    const calls = h.state.renderCalls;
    const retry = await app.generate({ prompt: text, requestId: rid("legacy") });
    assert.equal(retry.status, 409, "upgrading must not free a request that was in doubt");
    assert.equal((await retry.json()).details.attemptId, attempt.id);
    assert.equal(h.state.renderCalls, calls);
  });
});
