import assert from "node:assert/strict";
import { after, test } from "node:test";
import { falSetup, lookAgain, receiptOf, runFal, until, attemptOf, type FalSetup } from "./_falHarness.ts";
import { abortJob, isJobCanceled } from "../lib/inflight.ts";
import { resumeFalJobs } from "../lib/fal/lookup.ts";

/**
 * Cancelling while fal works. supportsCancel is false: a queued request is removed, a running one may still finish. So a
 * cancel after submission never releases the node - the attempt waits, parked, for the look-up that says how it really ended.
 */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });
async function setup(options: Parameters<typeof falSetup>[0] = {}) {
  const made = await falSetup(options);
  setups.push(made);
  return made;
}
const hold = (s: FalSetup, sess: ReturnType<FalSetup["session"]>) => s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId);

/** Starts a run that waits at fal, cancels it once the client has taken `polls` answers and asked again, and returns the settled run. */
async function cancelledRun(s: FalSetup, requestId: string, polls: number) {
  const sess = s.session();
  s.fake.hold = true;
  s.fake.stallStatusFrom = polls;
  const running = runFal(s.fx, sess, requestId);
  await until(() => [...s.fake.requests.values()].some((request) => request.stalledPolls > 0), `${polls} status answers taken and the next ask held`);
  s.fake.stallStatusFrom = null;
  abortJob(requestId);
  const settled = await running;
  return { sess, settled, attempt: settled.attempt! };
}

test("cancelled while the request is still queued: fal is told, the attempt waits parked, and the look-up ends it as failed", async () => {
  const s = await setup({ context: { falPollDelayMs: 5 } });
  const { sess, attempt } = await cancelledRun(s, "fal-cancel-queued", 1);
  assert.equal(attempt.status, "accepted");
  assert.equal(attempt.stage, "resume-pending");
  assert.equal(attempt.reasonCode, "CANCELED_AFTER_SUBMIT");
  assert.equal(hold(s, sess)?.kind, "uncertain", "a cancel is never a release: the node stays held");
  const request = [...s.fake.requests.values()][0]!;
  assert.equal(request.cancelCalls, 1);
  const receipt = receiptOf(attempt.id)!;
  assert.equal(receipt.canceled, true);
  assert.deepEqual([receipt.cancel?.code, receipt.cancel?.lastState], ["CANCELLATION_REQUESTED", "IN_QUEUE"]);

  const looked = await lookAgain(s, attempt.id);
  assert.equal(looked.started, true);
  assert.equal(looked.attempt.status, "failed");
  assert.equal(looked.attempt.reasonCode, "FAL_CANCELED_BY_REQUEST");
  assert.equal(hold(s, sess), null);
  assert.equal(s.fake.posts.length, 1);
});

test("cancelled while the request runs: fal may finish it anyway, and the look-up stores that result", async () => {
  const s = await setup({ context: { falPollDelayMs: 5 } });
  const { sess, attempt } = await cancelledRun(s, "fal-cancel-running", 2);
  assert.equal(attempt.status, "accepted");
  assert.equal(attempt.reasonCode, "CANCELED_AFTER_SUBMIT");
  assert.equal(hold(s, sess)?.kind, "uncertain");
  s.fake.release();
  const looked = await lookAgain(s, attempt.id);
  assert.equal(looked.attempt.status, "succeeded", "a result that was produced is stored whatever the user did meanwhile");
  assert.equal(hold(s, sess), null);
  assert.equal(s.fake.posts.length, 1);
});

test("a cancel that arrives after the file is in hand stores the result and says the cancel came too late", async () => {
  let abort: () => void = () => {};
  const s = await setup({ context: { falCheckpoint: (name) => { if (name === "file-downloaded") abort(); } } });
  abort = () => { abortJob("fal-cancel-late"); };
  const { attempt } = await runFal(s.fx, s.session(), "fal-cancel-late");
  assert.equal(attempt!.status, "succeeded");
  assert.equal(attempt!.reasonCode, "CANCEL_AFTER_RESULT");
  assert.equal([...s.fake.requests.values()][0]!.cancelCalls, 0, "there was nothing left to cancel at fal");
});

test("a cancel during the submission itself is unknown: the request may have been accepted", async () => {
  const s = await setup();
  const sess = s.session();
  s.fake.submitGate = new Promise<void>(() => {}); // the answer never comes; the cancel is what ends the submission
  const running = runFal(s.fx, sess, "fal-cancel-post");
  await until(() => s.fake.posts.length === 1, "the POST");
  abortJob("fal-cancel-post");
  const { attempt } = await running;
  assert.equal(attempt!.status, "unknown");
  assert.equal(attempt!.reasonCode, "CANCELED_AFTER_SUBMIT");
  assert.equal(attempt!.providerTaskId, null);
  assert.equal(hold(s, sess)?.kind, "uncertain");
  assert.equal([...s.fake.requests.values()][0]!.cancelCalls, 0, "without a request id there is nothing to cancel");
});

test("a request the user stopped waiting for is not looked up at start; the user's own look-up lifts the mark and puts it back if nothing came of it", async () => {
  const s = await setup({ context: { falPollDelayMs: 5, falTimeoutMs: 200 } });
  const { attempt } = await cancelledRun(s, "fal-cancel-restart", 2);
  const requestId = attempt.providerTaskId!;
  const polls = () => s.fake.requests.get(requestId)!.polls;
  const before = polls();

  await resumeFalJobs(s.fx.ctx, s.fx.core);
  assert.equal(polls(), before, "the start-up pass leaves a cancelled request alone");
  assert.equal(isJobCanceled("fal-cancel-restart"), true);

  const looked = await lookAgain(s, attempt.id);
  assert.equal(looked.started, true);
  assert.ok(polls() > before, "the user's look-up asked fal");
  assert.equal(attemptOf(s.fx, attempt.id).status, "accepted", "the request still runs, so the attempt is parked again");
  assert.equal(receiptOf(attempt.id)?.canceled, true, "the mark is back");
});
