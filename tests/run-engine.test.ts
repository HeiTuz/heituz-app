import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import type { StepDriver } from "../lib/engine/core.ts";
import type { SubmitOutcome } from "../lib/engine/submit.ts";
import { sha256Hex } from "../lib/atomicPublish.ts";

/**
 * Engine behavior against a fake provider: success, definite failure, delayed completion,
 * receipt loss, duplicate submission, new attempts after unknown, and reuse. Nothing here
 * reaches a network; `fake.calls` counts the submissions that would have been paid.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });
async function fixture(): Promise<EngineFixture> {
  const fx = await engineFixture();
  fixtures.push(fx);
  return fx;
}

type Created = Extract<SubmitOutcome, { kind: "created" }>;

async function submit(fx: EngineFixture, sess: ReturnType<EngineFixture["session"]>, requestId: string, extra: { prompt?: string; reuse?: "never" | "if-same-input"; supersedes?: string } = {}): Promise<SubmitOutcome> {
  return fx.modules.submit.submitNodeRun({
    ctx: fx.ctx, core: fx.core, requestId, supersedesAttemptId: extra.supersedes,
    body: { prompt: extra.prompt ?? "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node", reuse: extra.reuse ?? "never" },
  });
}

function created(outcome: SubmitOutcome): Created {
  assert.equal(outcome.kind, "created", JSON.stringify(outcome));
  return outcome as Created;
}

function drive(fx: EngineFixture, outcome: Created, driver: StepDriver, isCanceled = () => false) {
  return fx.core.drive({ attemptId: outcome.attempt!.id, driver, signal: new AbortController().signal, isCanceled, generatedDir: fx.generatedDir });
}

const attemptOf = (fx: EngineFixture, id: string) => fx.modules.ledger.getAttempt(fx.core.db, id)!;
const files = async (fx: EngineFixture) => (await readdir(fx.generatedDir)).sort();

test("success: the attempt is committed as submitting before the provider is called, then the result is published and verified", async () => {
  const fx = await fixture();
  const sess = fx.session();
  const outcome = created(await submit(fx, sess, "req-success"));
  assert.equal(outcome.run.status, "planned");
  assert.equal(attemptOf(fx, outcome.attempt!.id).status, "planned");
  assert.equal(attemptOf(fx, outcome.attempt!.id).requestHash.length, 64);

  let seenWhileDispatching: string | undefined;
  const driver: StepDriver = { dispatch: async (io) => {
    seenWhileDispatching = attemptOf(fx, outcome.attempt!.id).status; // the row says submitting BEFORE the call is answered
    return fx.fake.driver("a quiet harbour").dispatch(io);
  } };
  const result = await drive(fx, outcome, driver);
  assert.equal(seenWhileDispatching, "submitting");
  assert.equal(result.state, "succeeded");
  const attempt = attemptOf(fx, outcome.attempt!.id);
  assert.equal(attempt.status, "succeeded");
  assert.ok(attempt.submittedAt && attempt.finishedAt && attempt.submittedAt <= attempt.finishedAt);
  assert.equal(fx.modules.ledger.getRun(fx.core.db, outcome.run.id)!.status, "succeeded");
  // The published file is exactly what the ledger recorded.
  const image = await readFile(join(fx.generatedDir, attempt.resultFilename!));
  assert.equal(sha256Hex(image), attempt.resultSha256);
  assert.equal(attempt.resultFilename, `${attempt.outputNodeId}.png`);
  assert.deepEqual(await files(fx), [attempt.resultFilename, `${attempt.resultFilename}.json`], "no staging file is left behind");
  assert.equal(fx.fake.calls.length, 1);
});

test("definite failure: the provider rejects, nothing is stored, the attempt is failed with the reason", async () => {
  const fx = await fixture();
  const sess = fx.session();
  fx.fake.behavior = { kind: "reject", status: 400, code: "invalid_request" };
  const outcome = created(await submit(fx, sess, "req-reject"));
  const result = await drive(fx, outcome, fx.fake.driver("p"));
  assert.equal(result.state, "failed");
  const attempt = attemptOf(fx, outcome.attempt!.id);
  assert.equal(attempt.status, "failed");
  assert.equal(attempt.reasonCode, "invalid_request");
  assert.equal(attempt.resultFilename, null);
  assert.deepEqual(await files(fx), []);
  assert.equal(fx.modules.ledger.getRun(fx.core.db, outcome.run.id)!.status, "failed");
});

test("delayed completion: while the provider is silent the ledger says submitting and the run says running", async () => {
  const fx = await fixture();
  const sess = fx.session();
  const release = fx.fake.hold();
  const outcome = created(await submit(fx, sess, "req-slow"));
  const work = drive(fx, outcome, fx.fake.driver("p"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attemptOf(fx, outcome.attempt!.id).status, "submitting");
  assert.equal(fx.modules.ledger.getRun(fx.core.db, outcome.run.id)!.status, "running");
  assert.equal(fx.modules.ledger.findOpenStepForNode(fx.core.db, sess.sessionId, sess.nodeId)?.requestId, "req-slow");
  release();
  assert.equal((await work).state, "succeeded");
  assert.equal(fx.modules.ledger.findOpenStepForNode(fx.core.db, sess.sessionId, sess.nodeId), null);
});

test("receipt lost: the provider did the work but we never saw it, so the attempt is unknown and stays unknown", async () => {
  const fx = await fixture();
  const sess = fx.session();
  fx.fake.behavior = { kind: "receipt-lost" };
  const outcome = created(await submit(fx, sess, "req-lost"));
  const result = await drive(fx, outcome, fx.fake.driver("p"));
  assert.equal(result.state, "unknown");
  const attempt = attemptOf(fx, outcome.attempt!.id);
  assert.equal(attempt.status, "unknown");
  assert.equal(attempt.reasonCode, "PROVIDER_RECEIPT_LOST");
  assert.deepEqual(await files(fx), []);
  // Final: it cannot be driven again, and recovery does not touch it.
  await assert.rejects(drive(fx, outcome, fx.fake.driver("p")), { code: "ATTEMPT_NOT_PLANNED" });
  const report = await fx.restart().recover();
  assert.deepEqual(report.settled, []);
  assert.equal(attemptOf(fx, outcome.attempt!.id).status, "unknown");
  assert.equal(fx.fake.calls.length, 1, "the unknown attempt was never resubmitted");
});

test("duplicate submission: the same request id twice yields one run and one dispatch", async () => {
  const fx = await fixture();
  const sess = fx.session();
  const [first, second] = await Promise.all([submit(fx, sess, "req-dup"), submit(fx, sess, "req-dup")]);
  const kinds = [first.kind, second.kind].sort();
  assert.deepEqual(kinds, ["created", "duplicate"]);
  const winner = created(first.kind === "created" ? first : second);
  const loser = (first.kind === "duplicate" ? first : second) as Extract<SubmitOutcome, { kind: "duplicate" }>;
  assert.equal(loser.sameRequest, true);
  assert.equal(loser.run.id, winner.run.id);
  await drive(fx, winner, fx.fake.driver("p"));
  assert.equal(fx.fake.calls.length, 1);
  assert.equal((await submit(fx, sess, "req-dup")).kind, "duplicate", "also after the run finished");
  assert.equal(fx.modules.ledger.listRuns(fx.core.db).length, 1);
});

test("a request id reused with different content is a conflict, not a replay", async () => {
  const fx = await fixture();
  const sess = fx.session();
  created(await submit(fx, sess, "req-same-id", { prompt: "one" }));
  const second = await submit(fx, sess, "req-same-id", { prompt: "two" });
  assert.equal(second.kind, "duplicate");
  assert.equal((second as Extract<SubmitOutcome, { kind: "duplicate" }>).sameRequest, false);
});

test("a node with an attempt in flight refuses a second run under another request id", async () => {
  const fx = await fixture();
  const sess = fx.session();
  const first = created(await submit(fx, sess, "req-a"));
  const second = await submit(fx, sess, "req-b");
  assert.equal(second.kind, "busy");
  assert.deepEqual((second as Extract<SubmitOutcome, { kind: "busy" }>).open, { runId: first.run.id, requestId: "req-a" });
  await drive(fx, first, fx.fake.driver("p"));
  created(await submit(fx, sess, "req-b")); // once the first has finished the node is free again
  assert.equal(fx.fake.calls.length, 1);
});

test("a node whose earlier attempt is unknown refuses a plain new run; only the user's explicit choice starts another, as a new attempt that points at the old one", async () => {
  const fx = await fixture();
  const sess = fx.session();
  fx.fake.behavior = { kind: "receipt-lost" };
  const first = created(await submit(fx, sess, "req-1"));
  await drive(fx, first, fx.fake.driver("p"));
  const before = JSON.stringify(attemptOf(fx, first.attempt!.id));
  fx.fake.behavior = { kind: "success" };

  const refused = await submit(fx, sess, "req-2");
  assert.equal(refused.kind, "uncertain", "one click is not enough: the first attempt may have been billed");
  assert.equal((refused as Extract<SubmitOutcome, { kind: "uncertain" }>).hold.attemptId, first.attempt!.id);
  assert.equal(fx.fake.calls.length, 1, "nothing was sent");
  assert.equal(fx.modules.ledger.getRunByRequestId(fx.core.db, "req-2"), null, "a refused request leaves no run behind");
  const wrongTarget = await submit(fx, sess, "req-2", { supersedes: "att_not_this_one" });
  assert.equal(wrongTarget.kind, "uncertain", "the decision must name the attempt that is actually in doubt");

  const second = created(await submit(fx, sess, "req-2", { supersedes: first.attempt!.id }));
  assert.notEqual(second.attempt!.id, first.attempt!.id);
  assert.equal(second.attempt!.supersedes, first.attempt!.id);
  await drive(fx, second, fx.fake.driver("p"));
  assert.equal(JSON.stringify(attemptOf(fx, first.attempt!.id)), before, "the unknown attempt is evidence and is not rewritten");
  assert.equal(attemptOf(fx, second.attempt!.id).status, "succeeded");
  assert.equal(fx.fake.calls.length, 2);
  created(await submit(fx, sess, "req-3")); // the node is free again: the first attempt was superseded, the second succeeded
});

test("an accepted attempt that is only waiting to be looked up holds the node; a decision to generate anew releases it, and the old task can still finish into its own attempt", async () => {
  const fx = await fixture();
  const sess = fx.session();
  fx.fake.behavior = { kind: "accept-then-hang", taskId: "task-7" };
  const parkedRun = created(await submit(fx, sess, "req-parked"));
  fx.core.beginSubmission(parkedRun.attempt!.id);
  fx.core.markAccepted(parkedRun.attempt!.id, "task-7");
  fx.modules.ledger.patchAttempt(fx.core.db, parkedRun.attempt!.id, ["accepted"], { stage: "resume-pending" });

  assert.equal((await submit(fx, sess, "req-b")).kind, "uncertain", "a parked attempt blocks a plain run");
  assert.equal(fx.fake.calls.length, 0);
  fx.fake.behavior = { kind: "success" };
  const replacement = created(await submit(fx, sess, "req-b", { supersedes: parkedRun.attempt!.id }));
  assert.equal(replacement.attempt!.supersedes, parkedRun.attempt!.id);
  assert.equal(attemptOf(fx, parkedRun.attempt!.id).status, "accepted", "the old task is left as it was");
  await drive(fx, replacement, fx.fake.driver("p"));
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId), null, "once the new attempt is done the superseded one no longer holds the node");

  // The old KIE task finishes later: its result goes to ITS attempt, it is not thrown away and not given to the new one.
  const late = await fx.core.drive({ attemptId: parkedRun.attempt!.id, resume: true, signal: new AbortController().signal, isCanceled: () => false,
    generatedDir: fx.generatedDir, driver: fx.fake.driver("p") });
  assert.equal(late.state, "succeeded");
  const lateAttempt = attemptOf(fx, parkedRun.attempt!.id);
  assert.equal(lateAttempt.status, "succeeded");
  assert.notEqual(lateAttempt.resultFilename, attemptOf(fx, replacement.attempt!.id).resultFilename);
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, lateAttempt.resultFilename!))), lateAttempt.resultSha256);
  assert.equal(fx.fake.calls.length, 1, "the late completion was a lookup, not a dispatch");
});

test("a run that takes an earlier result calls no provider, so a node in doubt does not stop it", async () => {
  const fx = await fixture();
  const sess = fx.session();
  await drive(fx, created(await submit(fx, sess, "req-ru1", { reuse: "if-same-input" })), fx.fake.driver("p"));
  fx.fake.behavior = { kind: "receipt-lost" };
  await drive(fx, created(await submit(fx, sess, "req-ru2", { prompt: "something else" })), fx.fake.driver("p"));
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId)?.state, "unknown");
  assert.equal((await submit(fx, sess, "req-ru3", { prompt: "yet another" })).kind, "uncertain");
  const reused = created(await submit(fx, sess, "req-ru4", { reuse: "if-same-input" }));
  assert.equal(reused.attempt, null);
  assert.equal(fx.fake.calls.length, 2);
});

test("reuse if-same-input: an identical input takes the earlier result without dispatching, and the plan says so", async () => {
  const fx = await fixture();
  const sess = fx.session();
  const first = created(await submit(fx, sess, "req-r1", { reuse: "if-same-input" }));
  assert.equal(first.built.plan.steps[0]!.reuse.applied, false, "nothing to reuse yet");
  await drive(fx, first, fx.fake.driver("p"));
  const filesBefore = await files(fx);
  const second = created(await submit(fx, sess, "req-r2", { reuse: "if-same-input" }));
  assert.equal(second.attempt, null, "no attempt is made for a reused step");
  const reuse = second.built.plan.steps[0]!.reuse;
  assert.equal(reuse.applied, true);
  assert.equal(reuse.candidate?.attemptId, first.attempt!.id);
  assert.equal(second.run.status, "succeeded");
  const view = fx.modules.ledger.listSteps(fx.core.db, second.run.id)[0]!;
  assert.equal(view.reusedFromAttemptId, first.attempt!.id);
  assert.equal(fx.fake.calls.length, 1);
  assert.deepEqual(await files(fx), filesBefore);
});

test("reuse never (the default): re-running an identical node dispatches again", async () => {
  const fx = await fixture();
  const sess = fx.session();
  await drive(fx, created(await submit(fx, sess, "req-n1")), fx.fake.driver("p"));
  const second = created(await submit(fx, sess, "req-n2"));
  const planned = second.built.plan.steps[0]!.reuse;
  assert.equal(planned.applied, false);
  assert.equal(planned.policy, "never");
  await drive(fx, second, fx.fake.driver("p"));
  assert.equal(fx.fake.calls.length, 2);
});

test("reuse is refused when the earlier result file no longer matches its recorded sha256", async () => {
  const fx = await fixture();
  const sess = fx.session();
  const first = created(await submit(fx, sess, "req-t1", { reuse: "if-same-input" }));
  await drive(fx, first, fx.fake.driver("p"));
  const published = join(fx.generatedDir, attemptOf(fx, first.attempt!.id).resultFilename!);
  await writeFile(published, "tampered");
  const second = created(await submit(fx, sess, "req-t2", { reuse: "if-same-input" }));
  assert.equal(second.built.plan.steps[0]!.reuse.candidate, null);
  assert.ok(second.attempt, "a tampered result is not reused; the step dispatches");
});

test("accepted and a lost connection: a reconcile-capable attempt stays accepted for a lookup, others become unknown", async () => {
  const fx = await fixture();
  const sess = fx.session();
  fx.fake.behavior = { kind: "accept-then-hang", taskId: "task-9" };
  const outcome = created(await submit(fx, sess, "req-acc"));
  // The oauth lane cannot be looked up again: accepted + connection lost is unknown.
  assert.equal(attemptOf(fx, outcome.attempt!.id).supportsReconcile, false);
  const result = await drive(fx, outcome, fx.fake.driver("p"));
  assert.equal(result.state, "unknown");
  assert.equal(attemptOf(fx, outcome.attempt!.id).providerTaskId, "task-9");
});
