import assert from "node:assert/strict";
import { after, test } from "node:test";
import { falSetup, lookAgain, runFal, attemptOf, receiptOf, type FalSetup } from "./_falHarness.ts";
import { resumeFalJobs, startFalLookup } from "../lib/fal/lookup.ts";
import { LAYERS_MODEL_ID } from "../shared/workflow/splitNodes.ts";

/**
 * Past fal attempts stay in the ledger exactly as they were, and nothing asks fal about them any more: a layer decomposition (retired) is parked
 * without a port, and a request of a retired model, looked up where only KIE is configured, is never sent to KIE.
 */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });

/** A parked attempt (accepted at fal, waiting for a look-up) that the queue still holds; its model is then rewritten the way an old ledger row would carry it. */
async function parkedAttempt(model: string, context: Parameters<typeof falSetup>[0] = {}) {
  const s = await falSetup({ ...context, context: { falPollDelayMs: 5, falTimeoutMs: 150, ...context.context } });
  setups.push(s);
  s.fake.hold = true;
  const { attempt } = await runFal(s.fx, s.session(), `retired-${model}`);
  assert.equal(attempt!.status, "accepted");
  assert.equal(attempt!.stage, "resume-pending");
  s.fx.core.db.prepare("UPDATE attempts SET model = ? WHERE id = ?").run(model, attempt!.id);
  return { s, attemptId: attempt!.id };
}
/** Status, result and cancel asks made of the queue so far. */
const asked = (s: FalSetup): number => [...s.fake.requests.values()].reduce((n, request) => n + request.polls + request.resultCalls + request.cancelCalls, 0);

test("a stored layer decomposition attempt is left accepted at start-up and parked by a look-up, and no port is asked either time", async () => {
  const { s, attemptId } = await parkedAttempt(LAYERS_MODEL_ID);
  const before = asked(s), posts = s.fake.posts.length;
  s.fake.release();

  await resumeFalJobs(s.fx.ctx, s.fx.core);
  assert.equal(asked(s), before, "the start-up pass does not ask fal");
  assert.equal(attemptOf(s.fx, attemptId).status, "accepted");
  assert.equal(attemptOf(s.fx, attemptId).providerTaskId !== null, true, "the ledger keeps the request id");

  const looked = await lookAgain(s, attemptId);
  assert.equal(looked.started, true);
  assert.equal(asked(s), before, "the look-up does not ask fal either");
  assert.equal(looked.attempt.status, "accepted", "it is neither settled nor changed");
  assert.equal(looked.attempt.stage, "resume-pending");
  assert.equal(looked.attempt.reasonCode, "FAL_LAYERS_RETIRED");
  assert.equal(s.fake.posts.length, posts);
  assert.equal(receiptOf(attemptId)?.status, "accepted", "and the receipt is untouched");
});

test("startFalLookup on a layer decomposition parks it with the retired code, with no port at all", async () => {
  const { s, attemptId } = await parkedAttempt(LAYERS_MODEL_ID);
  const jobId = s.fx.modules.ledger.jobRequestIdOfAttempt(s.fx.core.db, attemptId)!;
  assert.equal(s.fx.core.beginLookup(attemptId), true);
  const noPort = { ...s.fx.ctx, falPort: undefined, kieApiKey: undefined, cloudPort: undefined, cloudSession: undefined };
  await startFalLookup(noPort as never, s.fx.core, jobId, attemptId);
  assert.equal(attemptOf(s.fx, attemptId).reasonCode, "FAL_LAYERS_RETIRED");
});

test("a retired model's fal-queue attempt, looked up on a development build that has only a KIE key, is never sent to KIE and stays parked with an unknown outcome", async () => {
  const { s, attemptId } = await parkedAttempt("gpt-image-2-6-flare");
  const kieCalls: string[] = [];
  s.fx.ctx.falPort = undefined;
  s.fx.ctx.kieApiKey = "kie-test-key";
  s.fx.ctx.kieFetch = (async (url: string) => { kieCalls.push(String(url)); throw new Error("KIE must not be asked about a fal request"); }) as unknown as typeof fetch;
  const before = asked(s);
  const looked = await lookAgain(s, attemptId);
  assert.equal(looked.started, true);
  assert.deepEqual(kieCalls, [], "no KIE call was made");
  assert.equal(asked(s), before, "and the fal queue was not asked");
  assert.equal(looked.attempt.status, "accepted", "the attempt is parked for a look-up that has no way to ask");
  assert.equal(looked.attempt.reasonCode, "FAL_LOOKUP_UNAVAILABLE");
});
