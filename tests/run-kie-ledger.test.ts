import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { KIE_MODEL } from "../lib/kie/schema.ts";
import type { KieReceipt } from "../lib/kie/taskStore.ts";
import { sha256Hex } from "../lib/atomicPublish.ts";

/**
 * KIE is the one lane whose submissions can be looked up again (supportsReconcile), so it
 * is where the ledger's `accepted` state matters. The KIE client keeps its own receipt; the
 * ledger records the same task id the moment KIE returns it and takes over from there.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

interface KieFake {
  creates: number;
  queries: number;
  failQueries: number;
  createFails: boolean;
}

function kieContext(png: Buffer, fake: KieFake) {
  const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }), { headers: { "content-type": "application/json" } });
  const kieFetch = (async (url: string | URL) => {
    const target = String(url);
    if (target.endsWith("/createTask")) {
      fake.creates++;
      if (fake.createFails) throw new TypeError("fetch failed");
      return json({ taskId: "task-1" });
    }
    fake.queries++;
    if (fake.failQueries > 0) { fake.failQueries--; return new Response("{}", { status: 503 }); }
    return json({ taskId: "task-1", state: "success", resultJson: JSON.stringify({ resultUrls: ["https://fixture.invalid/a.png"] }) });
  }) as typeof fetch;
  return { kieApiKey: "kie-fixture", kiePollDelayMs: 0, kieFetch, kieDownloadImage: async () => new Uint8Array(png) };
}

async function setup() {
  const png = await tinyPng();
  const fake: KieFake = { creates: 0, queries: 0, failQueries: 0, createFails: false };
  const fx = await engineFixture({ context: kieContext(png, fake) });
  fixtures.push(fx);
  return { fx, fake, png };
}

function fakeRes() {
  const res = { headersSent: false, writableEnded: false, statusCode: 0, body: undefined as unknown,
    status(code: number) { res.statusCode = code; return res; },
    json(value: unknown) { res.body = value; res.writableEnded = true; res.headersSent = true; return res; },
    setHeader() { return res; }, writeHead() { return res; }, write() { return true; }, end() { res.writableEnded = true; return res; } };
  return res;
}

async function runKie(fx: EngineFixture, sess: ReturnType<EngineFixture["session"]>, requestId: string) {
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId,
    body: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", format: "png", async: true },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  assert.equal(outcome.kind, "created", JSON.stringify(outcome));
  const created = outcome as Extract<typeof outcome, { kind: "created" }>;
  const { launchNodeRun } = await import("../lib/engine/launch.ts");
  const res = fakeRes();
  await launchNodeRun({ ctx: fx.ctx, core: fx.core, run: created.run, attempt: created.attempt!, step: created.step, rawPrompt: "a blue square",
    res: res as never, mode: { async: true, stream: false }, startedAt: Date.now(), accepted: { requestId } });
  return created;
}

const attemptOf = (fx: EngineFixture, id: string) => fx.modules.ledger.getAttempt(fx.core.db, id)!;

test("a KIE run is accepted in the ledger with the provider's task id and then succeeds from that task", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  const created = await runKie(fx, sess, "kie-ok");
  const attempt = attemptOf(fx, created.attempt!.id);
  assert.equal(attempt.status, "succeeded");
  assert.equal(attempt.supportsReconcile, true);
  assert.equal(attempt.billing, "credits");
  assert.equal(attempt.providerTaskId, "task-1");
  assert.ok(attempt.acceptedAt && attempt.submittedAt && attempt.acceptedAt >= attempt.submittedAt);
  assert.equal(fake.creates, 1);
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, attempt.resultFilename!))), attempt.resultSha256);
});

test("a submission whose answer was lost is unknown and a later resume cannot resubmit it", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.createFails = true;
  const created = await runKie(fx, sess, "kie-lost");
  const attempt = attemptOf(fx, created.attempt!.id);
  assert.equal(attempt.status, "unknown");
  assert.equal(attempt.providerTaskId, null);
  assert.equal(attempt.reasonCode, "KIE_SUBMISSION_UNKNOWN");
  const { resumeKieJob } = await import("../lib/kie/recovery.ts");
  await resumeKieJob(fx.ctx, "kie-lost");
  assert.equal(attemptOf(fx, created.attempt!.id).status, "unknown");
  assert.equal(fake.creates, 1, "a resume never sends createTask");
});

test("polling fails after acceptance: the attempt stays accepted and HOLDS the node; the lookup completes the same attempt and frees it", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.failQueries = 99;
  const created = await runKie(fx, sess, "kie-poll");
  assert.equal(attemptOf(fx, created.attempt!.id).status, "accepted", "accepted, not unknown: the task can still be asked about");
  assert.equal(attemptOf(fx, created.attempt!.id).providerTaskId, "task-1");
  assert.equal(attemptOf(fx, created.attempt!.id).stage, "resume-pending");
  // The task may well be running and billed at KIE. A second submission of this node is therefore refused
  // (it would pay twice), not allowed because "nobody is polling right now".
  assert.deepEqual(fx.modules.ledger.findOpenStepForNode(fx.core.db, sess.sessionId, sess.nodeId), { runId: created.run.id, requestId: "kie-poll" });
  const hold = fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId)!;
  assert.deepEqual([hold.kind, hold.attemptId, hold.reconcilable], ["uncertain", created.attempt!.id, true]);
  const again = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "kie-poll-again",
    body: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", format: "png", async: true },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  assert.equal(again.kind, "uncertain");
  assert.equal(fake.creates, 1, "no second createTask");

  fake.failQueries = 0;
  const { resumeKieJob } = await import("../lib/kie/recovery.ts");
  await resumeKieJob(fx.ctx, "kie-poll");
  const attempt = attemptOf(fx, created.attempt!.id);
  assert.equal(attempt.status, "succeeded");
  assert.equal(fx.modules.ledger.listRuns(fx.core.db).length, 1, "the resume did not make a second run");
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId), null);
  assert.equal(fake.creates, 1);
});

test("the user may still choose to generate anew while the old task is parked; the old task, finishing later, keeps its own result", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.failQueries = 99;
  const parked = await runKie(fx, sess, "kie-old-task");
  assert.equal(attemptOf(fx, parked.attempt!.id).stage, "resume-pending");
  const second = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "kie-new-task", supersedesAttemptId: parked.attempt!.id,
    body: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", format: "png", async: true },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  assert.equal(second.kind, "created");
  assert.equal((second as { attempt: { supersedes: string | null } }).attempt.supersedes, parked.attempt!.id);
  assert.equal(attemptOf(fx, parked.attempt!.id).status, "accepted", "the earlier task is not abandoned");

  fake.failQueries = 0;
  const { resumeKieJob } = await import("../lib/kie/recovery.ts");
  await resumeKieJob(fx.ctx, "kie-old-task");
  const late = attemptOf(fx, parked.attempt!.id);
  assert.equal(late.status, "succeeded", "the result of the earlier task was kept");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, late.resultFilename!))), late.resultSha256);
});

test("a failure while reading the KIE receipt for the sidecar does not cost the downloaded image: it is stored and the attempt succeeds", async () => {
  const png = await tinyPng();
  const fake: KieFake = { creates: 0, queries: 0, failQueries: 0, createFails: false };
  const context = kieContext(png, fake);
  let corruptReceipt: (() => void) | undefined;
  // The image has been downloaded when this runs; from here on the receipt cannot be read back (invalid JSON).
  const download = async () => { corruptReceipt?.(); return new Uint8Array(png); };
  const fx = await engineFixture({ context: { ...context, kieDownloadImage: download } });
  fixtures.push(fx);
  const sess = fx.session();
  corruptReceipt = () => fx.modules.db.getDb().prepare("UPDATE _meta SET value = '{broken' WHERE key LIKE 'provider.kie.%'").run();
  const created = await runKie(fx, sess, "kie-meta");
  const attempt = attemptOf(fx, created.attempt!.id);
  assert.equal(attempt.status, "succeeded", "the bytes reached the commit although the side table could not be read");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, attempt.resultFilename!))), attempt.resultSha256);
  const sidecar = JSON.parse(await readFile(join(fx.generatedDir, `${attempt.resultFilename}.json`), "utf8")) as Record<string, unknown>;
  assert.equal(sidecar.requestId, "kie-meta", "the sidecar is still written, without the part that could not be read");
  assert.equal(fake.creates, 1);
});

test("after a restart an accepted KIE attempt is resumed by lookup: same attempt, zero createTask", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  // What the previous process left behind: a run accepted by KIE, the KIE receipt, and a dead owner.
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "kie-restart",
    body: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", format: "png", async: true },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  assert.equal(outcome.kind, "created");
  const created = outcome as Extract<typeof outcome, { kind: "created" }>;
  fx.core.beginSubmission(created.attempt!.id);
  fx.core.markAccepted(created.attempt!.id, "task-1");
  const { createDbKieTaskStore } = await import("../lib/kie/dbTaskStore.ts");
  const receipt: KieReceipt = { requestId: "kie-restart", fingerprint: "f", status: "accepted", taskId: "task-1", ownerPid: 0,
    recovery: { surface: "node", actualPrompt: "a blue square", body: { provider: "kie", model: KIE_MODEL, prompt: "a blue square", size: "1024x1024",
      format: "png", n: 1, mode: "direct", sessionId: sess.sessionId, clientNodeId: sess.nodeId } } };
  await createDbKieTaskStore().reserve(receipt);

  const restarted = fx.restart();
  const { runLedgerRecovery } = await import("../lib/engine/service.ts");
  const report = await runLedgerRecovery(restarted);
  assert.deepEqual(report.resumable.map((entry) => entry.id), [created.attempt!.id]);
  assert.equal(attemptOf(fx, created.attempt!.id).status, "accepted");

  const { resumeKieJob } = await import("../lib/kie/recovery.ts");
  await resumeKieJob(fx.ctx, "kie-restart");
  const attempt = attemptOf(fx, created.attempt!.id);
  assert.equal(attempt.status, "succeeded");
  assert.equal(attempt.ownerInstance, restarted.instanceId, "the restarted engine adopted it");
  assert.equal(fake.creates, 0, "the restarted app never sent createTask");
  assert.ok(fake.queries >= 1);
  assert.equal(fx.modules.ledger.listRuns(restarted.db).length, 1);
});

test("a KIE receipt that predates the ledger is resumed into a new run created directly in the accepted state", async () => {
  const { fx, fake } = await setup();
  const { createDbKieTaskStore } = await import("../lib/kie/dbTaskStore.ts");
  await createDbKieTaskStore().reserve({ requestId: "kie-old", fingerprint: "f", status: "accepted", taskId: "task-1", ownerPid: 0,
    recovery: { surface: "node", actualPrompt: "a blue square", body: { provider: "kie", model: KIE_MODEL, prompt: "a blue square", size: "1024x1024",
      format: "png", n: 1, mode: "direct", sessionId: "s_old", clientNodeId: "n_old" } } });
  const { resumeKieJob } = await import("../lib/kie/recovery.ts");
  await resumeKieJob(fx.ctx, "kie-old");
  const run = fx.modules.ledger.getRunByRequestId(fx.core.db, "kie-old")!;
  assert.equal(run.source, "direct");
  const attempt = fx.modules.ledger.latestAttemptOfRun(fx.core.db, run.id)!;
  assert.equal(attempt.status, "succeeded");
  assert.equal(attempt.providerTaskId, "task-1");
  assert.equal(fake.creates, 0);
});

/** A KIE root step feeding an oauth step: the one shape of a run of several steps that has a KIE step in it (KIE takes no input images). */
async function twoStepRun(fx: EngineFixture, requestId: string) {
  const { sessions } = fx.modules;
  const created = sessions.createSession({ title: "kie then edit" });
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: [
      { id: "a", x: 0, y: 0, data: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", status: "empty" } },
      { id: "b", x: 0, y: 0, data: { prompt: "make it red", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" } },
    ],
    edges: [{ id: "e", source: "a", target: "b", data: { toPort: "source", toIndex: 0 } }] }) as { graphVersion: number };
  const { planRun, commitPlannedRun } = await import("../lib/engine/runPlanner.ts");
  const planning = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["b"], mode: "upstream", requestId,
    settings: { format: "png", quality: "low" } } });
  assert.equal(planning.ok, true, JSON.stringify(planning));
  const planned = (planning as { planned: Parameters<typeof commitPlannedRun>[1] }).planned;
  const outcome = commitPlannedRun(fx.core, planned, undefined, created.id);
  assert.equal(outcome.kind, "created");
  const attemptOf = (node: string) => planned.steps.find((step) => step.nodeId === node)!.attemptId!;
  return { sessionId: created.id, planned, a: attemptOf("a"), b: attemptOf("b"), runId: (outcome as { run: { id: string } }).run.id };
}

test("a run of several steps: the KIE step is resumed by its own job id after a restart, the same attempt, zero createTask", async () => {
  const { fx, fake } = await setup();
  const run = await twoStepRun(fx, "kie-multi");
  const jobOfA = run.planned.steps.find((step) => step.nodeId === "a")!.planStep.jobRequestId;
  assert.equal(jobOfA, "kie-multi.0");
  // What the previous process left behind: step a accepted by KIE (a receipt under the step's job id), step b never sent.
  fx.core.beginSubmission(run.a);
  fx.core.markAccepted(run.a, "task-1");
  const { createDbKieTaskStore } = await import("../lib/kie/dbTaskStore.ts");
  await createDbKieTaskStore().reserve({ requestId: jobOfA, fingerprint: "f", status: "accepted", taskId: "task-1", ownerPid: 0,
    recovery: { surface: "node", actualPrompt: "a blue square", body: { provider: "kie", model: KIE_MODEL, prompt: "a blue square", size: "1024x1024",
      format: "png", n: 1, mode: "direct", sessionId: run.sessionId, clientNodeId: "a" } } });

  const restarted = fx.restart();
  const { runLedgerRecovery } = await import("../lib/engine/service.ts");
  const report = await runLedgerRecovery(restarted);
  assert.deepEqual(report.resumable.map((entry) => entry.id), [run.a]);
  assert.equal(attemptOf(fx, run.b).status, "failed", "the step behind it was never sent");
  assert.equal(attemptOf(fx, run.b).reasonCode, "ENGINE_INTERRUPTED_BEFORE_SUBMIT");

  const { resumeKieJob } = await import("../lib/kie/recovery.ts");
  await resumeKieJob(fx.ctx, jobOfA);
  const attempt = attemptOf(fx, run.a);
  assert.equal(attempt.status, "succeeded", "the lookup completed step a's own attempt");
  assert.equal(attempt.ownerInstance, restarted.instanceId);
  assert.equal(fake.creates, 0, "no createTask after the restart");
  assert.ok(fake.queries >= 1);
  assert.equal(fx.modules.ledger.listRuns(restarted.db).length, 1, "no second run was made for the receipt");
  assert.equal(attemptOf(fx, run.b).status, "failed", "and the target step was not touched");
});

test("a run of several steps: recovery asks for the KIE receipt under the step's job id, not the run's", async () => {
  const { fx } = await setup();
  const run = await twoStepRun(fx, "kie-peek");
  fx.core.beginSubmission(run.a); // submitting when the process died: the receipt may tell whether KIE accepted it
  const seen: Array<string | null> = [];
  fx.modules.db.closeDb();
  const restarted = new fx.modules.core.RunCore({ peekProviderTask: async (_attempt, requestId) => { seen.push(requestId); return { taskId: "task-9" }; } });
  fx.modules.service.setRunCoreForTests(restarted);
  const report = await restarted.recover();
  assert.deepEqual(seen, ["kie-peek.0"], "the receipt of step a is filed under its job id");
  assert.equal(attemptOf(fx, run.a).status, "accepted");
  assert.equal(attemptOf(fx, run.a).providerTaskId, "task-9");
  assert.deepEqual(report.resumable.map((entry) => entry.id), [run.a]);
  assert.equal(attemptOf(fx, run.b).status, "failed");
});

test("the attempt a job id names is that step's, not the latest of the run", async () => {
  const { fx } = await setup();
  const run = await twoStepRun(fx, "kie-which");
  const ledger = fx.modules.ledger;
  assert.equal(ledger.attemptOfJobRequest(fx.core.db, "kie-which.0")!.attempt!.id, run.a);
  assert.equal(ledger.attemptOfJobRequest(fx.core.db, "kie-which")!.attempt!.id, run.b);
  assert.equal(ledger.jobRequestIdOfAttempt(fx.core.db, run.a), "kie-which.0");
  assert.equal(ledger.jobRequestIdOfAttempt(fx.core.db, run.b), "kie-which");
  assert.equal(ledger.attemptOfJobRequest(fx.core.db, "nope"), null);
});
