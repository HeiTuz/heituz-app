import assert from "node:assert/strict";
import { after, test } from "node:test";
import { attemptOf, falSetup, falBody, lookAgain, receiptOf, runFal, type FalSetup } from "./_falHarness.ts";
import { createDbFalReceiptStore } from "../lib/fal/receipt.ts";
import { executeFalImage } from "../lib/fal/execution.ts";
import { falSettingsOf } from "../lib/fal/runtime.ts";
import { resumeFalJobs } from "../lib/fal/lookup.ts";

/** However it is asked - twice, at once, after a failure, after a restart - one attempt makes at most one POST. */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });
async function setup(options: Parameters<typeof falSetup>[0] = {}) {
  const made = await falSetup(options);
  setups.push(made);
  return made;
}

test("the same request id sent twice is one run and one POST (the second is the same run, not a new one)", async () => {
  const s = await setup();
  const sess = s.session();
  const first = await runFal(s.fx, sess, "fal-twice");
  assert.equal(first.attempt!.status, "succeeded");
  const second = await runFal(s.fx, sess, "fal-twice");
  assert.equal(second.outcome.kind, "duplicate");
  assert.equal(s.fake.posts.length, 1);
});

test("two requests for the same node at once: one runs, the other is refused as in progress", async () => {
  const s = await setup({ context: { falPollDelayMs: 5, falTimeoutMs: 2000 } });
  const sess = s.session();
  s.fake.hold = true;
  const first = runFal(s.fx, sess, "fal-parallel-a");
  const second = await runFal(s.fx, sess, "fal-parallel-b");
  assert.ok(["busy", "uncertain"].includes(second.outcome.kind), second.outcome.kind);
  s.fake.release();
  assert.equal((await first).attempt!.status, "succeeded");
  assert.equal(s.fake.posts.length, 1);
});

test("calling the adapter a second time for the same attempt follows its receipt: still one POST", async () => {
  const s = await setup();
  const { attempt } = await runFal(s.fx, s.session(), "fal-adapter-twice");
  assert.equal(attempt!.status, "succeeded");
  const receipts = createDbFalReceiptStore();
  const deps = { port: s.fake.port(), receipts, settings: falSettingsOf(s.fx.ctx), timeoutMs: 5000 };
  const image = s.png.toString("base64");
  const request = { surface: "node" as const, provider: "fal" as const, requestId: "fal-adapter-twice", signal: new AbortController().signal, prompt: "a blue square",
    rawPrompt: "a blue square", references: [], sourceImage: null, contextMode: "parent-plus-refs" as const, searchMode: "off" as const, partialImages: 0 as const, nai: {},
    options: { model: "seedream-5-5", quality: "low", size: "fal:1:1:1K", moderation: "low", mode: "auto" as const, reasoningEffort: undefined, webSearchEnabled: false },
    fal: { attemptId: attempt!.id, jobRequestId: "fal-adapter-twice", format: "png", context: { sessionId: null, clientNodeId: null, parentNodeId: null, refsCount: 0, elementRevisions: null }, keep: async () => {} } };
  const followed = await executeFalImage(deps, request);
  assert.ok(followed.b64, "it went on from the receipt's request id and fetched the result again");
  assert.equal(s.fake.posts.length, 1, "no second POST for the same attempt");
  assert.ok(image.length > 0);
});

test("an attempt whose receipt has no request id is never sent again, whoever asks", async () => {
  const s = await setup();
  s.fake.submit = { kind: "reset-after-accept" };
  const { attempt } = await runFal(s.fx, s.session(), "fal-no-id-twice");
  assert.equal(attempt!.status, "unknown");
  const receipts = createDbFalReceiptStore();
  const deps = { port: s.fake.port(), receipts, settings: falSettingsOf(s.fx.ctx), timeoutMs: 5000 };
  const request = { surface: "node" as const, provider: "fal" as const, requestId: "fal-no-id-twice", signal: new AbortController().signal, prompt: "a blue square",
    rawPrompt: "a blue square", references: [], sourceImage: null, contextMode: "parent-plus-refs" as const, searchMode: "off" as const, partialImages: 0 as const, nai: {},
    options: { model: "seedream-5-5", quality: "low", size: "fal:1:1:1K", moderation: "low", mode: "auto" as const, reasoningEffort: undefined, webSearchEnabled: false },
    fal: { attemptId: attempt!.id, jobRequestId: "fal-no-id-twice", format: "png", context: { sessionId: null, clientNodeId: null, parentNodeId: null, refsCount: 0, elementRevisions: null }, keep: async () => {} } };
  await assert.rejects(executeFalImage(deps, request), (error: unknown) => (error as { code?: string }).code === "FAL_SUBMISSION_UNKNOWN");
  assert.equal(s.fake.posts.length, 1);
});

test("look-ups, repeated look-ups and the start-up pass together never POST, and only one look-up runs at a time", async () => {
  const s = await setup({ context: { falPollDelayMs: 5, falTimeoutMs: 250 } });
  const sess = s.session();
  s.fake.hold = true;
  const { attempt } = await runFal(s.fx, sess, "fal-lookups");
  assert.equal(attempt!.stage, "resume-pending");
  s.fake.release();
  const results = await Promise.all([lookAgain(s, attempt!.id), lookAgain(s, attempt!.id), resumeFalJobs(s.fx.ctx, s.fx.core)]);
  const starts = results.slice(0, 2).filter((result) => (result as { started: boolean }).started).length;
  assert.ok(starts <= 1, "a parked attempt is taken over by one look-up only");
  assert.equal(s.fx.modules.ledger.getAttempt(s.fx.core.db, attempt!.id)!.status, "succeeded");
  assert.equal(s.fake.posts.length, 1);
  assert.equal(receiptOf(attempt!.id)?.status, "success");
});

test("the UI and a CLI call with the same intent at the same moment cannot both reach fal", async () => {
  const s = await setup({ context: { falPollDelayMs: 5, falTimeoutMs: 2000 } });
  s.fake.hold = true;
  const direct = (requestId: string) => s.fx.modules.submit.submitNodeRun({ ctx: s.fx.ctx, core: s.fx.core, requestId, graph: null,
    body: falBody({ clientNodeId: "gi-0123456789abcdef0123456789abcdef", sessionId: undefined }) as never });
  const [a, b] = await Promise.all([direct("fal-intent-a"), direct("fal-intent-b")]);
  const created = [a, b].filter((outcome) => outcome.kind === "created");
  assert.equal(created.length, 1, "the second one is refused by the hold of the first");
  s.fake.release();
});

test("a look-up never calls submit or cancel, even on a port that would throw if it did", async () => {
  const s = await setup({ context: { falTimeoutMs: 1500, falPollDelayMs: 5 } });
  s.fake.hold = true;
  const { attempt } = await runFal(s.fx, s.session(), "fal-poisoned-port");
  assert.equal(attempt!.stage, "resume-pending");
  s.fake.release();
  const real = s.fake.port();
  const forbidden: string[] = [];
  const poisoned = { ...real,
    submit: async () => { forbidden.push("submit"); throw new Error("a look-up must not submit"); },
    cancel: async () => { forbidden.push("cancel"); throw new Error("a look-up must not cancel"); } };
  // the 150ms budget only parks the first run; the look-up itself must not race the clock under load
  const ctx = { ...s.fx.ctx, falPort: poisoned, falTimeoutMs: 5000 };
  assert.equal(s.fx.core.beginLookup(attempt!.id), true);
  const { startFalLookup } = await import("../lib/fal/lookup.ts");
  await startFalLookup(ctx as never, s.fx.core, "fal-poisoned-port", attempt!.id);
  assert.equal(attemptOf(s.fx, attempt!.id).status, "succeeded");
  assert.deepEqual(forbidden, []);
  assert.equal(s.fake.posts.length, 1);
});
