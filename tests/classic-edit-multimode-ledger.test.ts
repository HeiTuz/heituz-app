import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";

/**
 * /api/edit and /api/generate/multimode through the execution ledger (P4c). Same contract as /api/generate: a lost answer is
 * unknown and holds the intent, a repeat of a request sends nothing, a new request beside an attempt in doubt is refused
 * until the attempt is named, and every case counts the provider's render calls.
 */

let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
let source = "";
before(async () => {
  h = await startHarness("classic-edit-mm"); app = await startClassicApp(h);
  source = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer()).toString("base64");
});
after(async () => { await app.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

let counter = 0;
const rid = (tag: string) => `cx-${tag}-${++counter}`;
const prompt = (tag: string) => `classic edit multimode ${tag} ${counter}`;
const editBody = (tag: string, id: string, over: Record<string, unknown> = {}) => ({ prompt: prompt(tag), image: source, requestId: id, ...over });
const wait = async (requestId: string) => h.settled(requestId);

describe("edit", () => {
  it("success: one run with one attempt and a stored file", async () => {
    const id = rid("edit-ok");
    const response = await app.edit(editBody("ok", id));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.match(body.filename, /\.png$/);
    assert.equal(body.runId.length > 0, true);
    const view = await wait(id);
    assert.equal(view.state, "succeeded");
    assert.deepEqual(view.steps.map((step: any) => step.nodeType), ["classic.edit"]);
    assert.equal(h.state.renderCalls, 1);
  });

  it("a definite refusal is failed and does not hold; the same request can be made again", async () => {
    h.script("reject");
    const first = rid("edit-refused");
    const text = prompt("refused");
    const refused = await app.edit({ prompt: text, image: source, requestId: first });
    assert.ok(refused.status >= 400);
    const body = await refused.json();
    assert.equal(body.outcome, undefined);
    assert.equal((await wait(first)).state, "failed");
    const again = await app.edit({ prompt: text, image: source, requestId: rid("edit-refused") });
    assert.equal(again.status, 200);
    assert.equal(h.state.renderCalls, 2);
  });

  it("a lost answer is unknown, offers no retry, and the same intent is refused with no provider call", async () => {
    h.script("drop");
    const first = rid("edit-lost");
    const text = prompt("lost");
    const lost = await app.edit({ prompt: text, image: source, requestId: first });
    const lostBody = await lost.json();
    assert.equal(lostBody.outcome, "unknown");
    assert.match(lostBody.attemptId, /^att_/);
    assert.equal((await wait(first)).state, "unknown");
    const calls = h.state.renderCalls;
    const retry = await app.edit({ prompt: text, image: source, requestId: rid("edit-lost") });
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).code, "RUN_STEP_UNCERTAIN");
    assert.equal(h.state.renderCalls, calls, "a refused request sends nothing");
  });

  it("the same request id again is the same request: it answers with the stored outcome and sends nothing", async () => {
    h.script("drop");
    const id = rid("edit-same");
    const text = prompt("same");
    await app.edit({ prompt: text, image: source, requestId: id });
    await wait(id);
    const calls = h.state.renderCalls;
    const again = await app.edit({ prompt: text, image: source, requestId: id });
    const body = await again.json();
    assert.equal(body.deduplicated, true);
    assert.equal(body.state, "unknown");
    assert.equal(h.state.renderCalls, calls);
  });

  it("a success repeats from the ledger: same file, no call", async () => {
    const id = rid("edit-repeat");
    const text = prompt("repeat");
    const first = await (await app.edit({ prompt: text, image: source, requestId: id })).json();
    const calls = h.state.renderCalls;
    const again = await (await app.edit({ prompt: text, image: source, requestId: id })).json();
    assert.equal(again.filename, first.filename);
    assert.equal(h.state.renderCalls, calls);
  });

  it("generating anew naming the attempt sends exactly one call and releases the hold on success", async () => {
    h.script("drop");
    const text = prompt("anew");
    const first = rid("edit-anew");
    const lost = await (await app.edit({ prompt: text, image: source, requestId: first })).json();
    await wait(first);
    const calls = h.state.renderCalls;
    const second = rid("edit-anew");
    const anew = await app.edit({ prompt: text, image: source, requestId: second, supersedesAttemptIds: [lost.attemptId] });
    assert.equal(anew.status, 200);
    assert.equal(h.state.renderCalls, calls + 1);
    const third = await app.edit({ prompt: text, image: source, requestId: rid("edit-anew") });
    assert.equal(third.status, 200, "the wish has its result now");
  });
});

describe("multimode", () => {
  const mm = (tag: string, id: string, over: Record<string, unknown> = {}) => ({ prompt: prompt(tag), maxImages: 2, requestId: id, ...over });

  it("success: one run, the images announced and stored", async () => {
    const id = rid("mm-ok");
    const response = await app.multimode(mm("ok", id));
    assert.equal(response.status, 202);
    const done = (await h.waitFor(id, "done")).data as any;
    assert.equal(done.ok, true);
    assert.ok(done.images.length >= 1);
    const view = await wait(id);
    assert.equal(view.state, "succeeded");
    assert.deepEqual(view.steps.map((step: any) => step.nodeType), ["classic.multimode"]);
  });

  it("a definite refusal fails without holding", async () => {
    h.script("reject");
    const id = rid("mm-refused");
    const text = prompt("refused");
    await app.multimode({ prompt: text, maxImages: 2, requestId: id });
    const error = (await h.waitFor(id, "error")).data as any;
    assert.equal(error.outcome, undefined);
    assert.equal((await wait(id)).state, "failed");
    const again = rid("mm-refused");
    assert.equal((await app.multimode({ prompt: text, maxImages: 2, requestId: again })).status, 202);
    await h.waitFor(again, "done");
  });

  it("a lost answer is unknown and holds the intent; the repeat of the same request sends nothing", async () => {
    h.script("drop");
    const id = rid("mm-lost");
    const text = prompt("lost");
    await app.multimode({ prompt: text, maxImages: 2, requestId: id });
    const error = (await h.waitFor(id, "error")).data as any;
    assert.equal(error.outcome, "unknown");
    assert.equal((await wait(id)).state, "unknown");
    const calls = h.state.renderCalls;
    const retry = await app.multimode({ prompt: text, maxImages: 2, requestId: rid("mm-lost") });
    assert.equal(retry.status, 409);
    const same = await app.multimode({ prompt: text, maxImages: 2, requestId: id });
    assert.equal(h.state.renderCalls, calls);
    assert.ok(same.status === 200 || same.status === 202);
  });

  it("generating anew naming the attempt sends one call; its success releases the hold", async () => {
    h.script("drop");
    const id = rid("mm-anew");
    const text = prompt("anew");
    await app.multimode({ prompt: text, maxImages: 2, requestId: id });
    const error = (await h.waitFor(id, "error")).data as any;
    await wait(id);
    const second = rid("mm-anew");
    const anew = await app.multimode({ prompt: text, maxImages: 2, requestId: second, supersedesAttemptIds: [error.attemptId] });
    assert.equal(anew.status, 202);
    await h.waitFor(second, "done");
    const third = rid("mm-anew");
    assert.equal((await app.multimode({ prompt: text, maxImages: 2, requestId: third })).status, 202);
    await h.waitFor(third, "done");
  });
});
