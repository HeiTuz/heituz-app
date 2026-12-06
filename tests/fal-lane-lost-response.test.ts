import assert from "node:assert/strict";
import { after, test } from "node:test";
import { attemptOf, falSetup, lookAgain, receiptOf, runFal, type FalSetup } from "./_falHarness.ts";
import { peekProviderReceipt } from "../lib/engine/service.ts";

/**
 * v1 of the lane does not search for a request whose answer was lost: that attempt is unknown, the
 * node is held, and nothing - not "look again", not a restart, not a second call of the adapter - sends the request again.
 */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });
async function setup(options: Parameters<typeof falSetup>[0] = {}) {
  const made = await falSetup(options);
  setups.push(made);
  return made;
}

test("an answer lost after fal accepted the request is unknown and held; looking again asks nobody and sends nothing", async () => {
  const s = await setup();
  const sess = s.session();
  s.fake.submit = { kind: "reset-after-accept" };
  const { attempt } = await runFal(s.fx, sess, "fal-lost");
  assert.equal(attempt!.status, "unknown");
  assert.equal(attempt!.reasonCode, "FAL_SUBMISSION_UNKNOWN");
  assert.equal(attempt!.providerTaskId, null);
  assert.equal(s.fake.accepted, 1, "fal did take the request: the work exists, and so may the charge");
  assert.equal(receiptOf(attempt!.id)?.status, "unknown");
  assert.equal(s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId)?.kind, "uncertain");

  const looked = await lookAgain(s, attempt!.id);
  assert.equal(looked.result?.action, "still-unknown");
  assert.equal(looked.started, false);
  assert.equal(looked.attempt.status, "unknown");

  const second = await runFal(s.fx, sess, "fal-lost-second");
  assert.equal(second.outcome.kind, "uncertain", "the node does not go on beside work that may have been billed");
  assert.equal(s.fake.posts.length, 1);
  assert.equal([...s.fake.requests.values()].reduce((n, request) => n + request.polls + request.resultCalls + request.cancelCalls, 0), 0, "no status, result or cancel call was made for it either");
});

test("a restart after a lost answer finds a receipt without a request id and leaves the attempt unknown (no request id, no look-up)", async () => {
  const s = await setup();
  s.fake.submit = { kind: "reset-after-accept" };
  const { attempt } = await runFal(s.fx, s.session(), "fal-lost-restart");
  assert.equal(attempt!.status, "unknown");
  assert.equal(await peekProviderReceipt(attempt!, "fal-lost-restart"), null, "the receipt carries no request id to give back to the ledger");
});

/** A real database failure on the one write that records fal's answer: no update of a fal receipt to "accepted" can be made while it is installed. */
const REFUSE_ACCEPTED = "fal_refuse_accepted";
const failAcceptedWrites = (s: FalSetup) => s.fx.core.db.exec(`CREATE TRIGGER ${REFUSE_ACCEPTED} BEFORE UPDATE ON _meta
  WHEN NEW.key LIKE 'provider.fal.attempt.%' AND NEW.value LIKE '%"status":"accepted"%' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
const allowAcceptedWrites = (s: FalSetup) => s.fx.core.db.exec(`DROP TRIGGER ${REFUSE_ACCEPTED}`);

test("a receipt write that fails after fal answered does not cost the request id: the run goes on with it and the ledger has it", async () => {
  const s = await setup();
  failAcceptedWrites(s);
  const { attempt } = await runFal(s.fx, s.session(), "fal-receipt-write-fails");
  assert.equal(attempt!.status, "succeeded", "the answer's request id was used, not thrown away with the failed write");
  assert.ok(attempt!.providerTaskId, "and it reached the ledger through onAccepted");
  assert.equal(attempt!.providerTaskId, [...s.fake.requests.keys()][0]);
  assert.equal(s.fake.posts.length, 1);
  assert.equal(receiptOf(attempt!.id)?.requestId, undefined, "the receipt itself never got it, which is the failure this simulates");
});

test("when the run parks after such a failed write, the look-up rebuilds the receipt's address from the ledger's copy of the id and finishes the same request", async () => {
  const s = await setup({ context: { falTimeoutMs: 1500, falPollDelayMs: 5 } });
  const sess = s.session();
  failAcceptedWrites(s);
  s.fake.hold = true;
  const { attempt } = await runFal(s.fx, sess, "fal-receipt-write-fails-parked");
  assert.equal(attempt!.status, "accepted");
  assert.equal(attempt!.stage, "resume-pending");
  assert.ok(attempt!.providerTaskId);
  assert.equal(receiptOf(attempt!.id)?.requestId, undefined);
  assert.equal(s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId)?.kind, "uncertain");

  allowAcceptedWrites(s);
  s.fake.release();
  const looked = await lookAgain(s, attempt!.id);
  assert.equal(looked.started, true);
  assert.equal(looked.attempt.status, "succeeded");
  assert.equal(receiptOf(attempt!.id)?.requestId, attempt!.providerTaskId);
  assert.equal(receiptOf(attempt!.id)?.urlsDerived, true, "the address is derived, and the receipt says so");
  assert.equal(s.fake.posts.length, 1, "the look-up never submits");
});

test("only the user's explicit new run, naming the unknown attempt, may send again; the old hold lifts when that one succeeds, not before", async () => {
  const s = await setup();
  const sess = s.session();
  s.fake.submit = { kind: "reset-after-accept" };
  const { attempt } = await runFal(s.fx, sess, "fal-supersede-lost");
  assert.equal(attempt!.status, "unknown");
  s.fake.submit = { kind: "accept" };

  const wrong = await runFal(s.fx, sess, "fal-supersede-wrong", {}, { supersedesAttemptId: "att_not_this_one" });
  assert.equal(wrong.outcome.kind, "uncertain", "an id that is not the chain's end does not release the node");
  assert.equal(s.fake.posts.length, 1);

  s.fake.failure = { errorType: "runner_server_error", error: "x" };
  const failed = await runFal(s.fx, sess, "fal-supersede-fails", {}, { supersedesAttemptId: attempt!.id });
  assert.equal(failed.outcome.kind, "created");
  assert.equal(failed.attempt!.status, "failed");
  assert.equal(s.fake.posts.length, 2, "the user's choice sent one new request");
  assert.equal(s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId)?.kind, "uncertain", "a superseder that failed leaves the first attempt's doubt in place");

  s.fake.failure = null;
  const holder = s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId)!;
  assert.equal(holder.attemptId, attempt!.id, "the doubt still sits on the attempt whose answer was lost");
  const chained = await runFal(s.fx, sess, "fal-supersede-ok", {}, { supersedesAttemptId: holder.attemptId });
  assert.equal(chained.attempt!.status, "succeeded", JSON.stringify(chained.outcome));
  assert.equal(chained.attempt!.supersedes, attempt!.id);
  assert.equal(s.fake.posts.length, 3);
  assert.equal(s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId), null, "the result the user wanted exists, so the doubt is over");
  assert.equal(attemptOf(s.fx, attempt!.id).status, "unknown", "the first attempt is kept as it was");
});
