import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { KIE_MODEL } from "../lib/kie/schema.ts";
import { sha256Hex } from "../lib/atomicPublish.ts";
import { startKieLookup } from "../lib/engine/lookup.ts";

/**
 * Invariant I2: bytes the provider produced are not lost before the ledger confirms them, and when the provider can
 * hand them out again with a free GET (a KIE task id), that way back stays open. Where a KIE attempt used to end
 * `unknown` with the task id in its row - a result that could not be staged, a recovery pass that failed, a cancel
 * that came after the task was accepted - it now stays `accepted` and parked (`resume-pending`), the node stays
 * held, and "look again" or the next start fetches the result with GET only. Invariant I1 holds throughout: no
 * createTask is ever sent again.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) { try { chmodSync(fx.generatedDir, 0o700); } catch { /* removed */ } await fx.close(); } });

interface Fake { creates: number; queries: number; ready: boolean; downloads: number; breakStorageOnDownload: boolean; failQueries: number }

/**
 * `recovery: "unusable"` (the default here) makes the app's recovery folder unwritable too, so that these cases keep
 * exercising what they are about: a KIE result that could not be kept anywhere is fetched again by the task id. With
 * `"working"` the provider's bytes are also kept in the recovery folder, and "look again" publishes them from there.
 */
async function setup(hooks?: Parameters<typeof engineFixture>[0] extends infer O ? (O extends { hooks?: infer H } ? H : never) : never, recovery: "unusable" | "working" = "unusable") {
  const png = await tinyPng();
  const fake: Fake = { creates: 0, queries: 0, ready: true, downloads: 0, breakStorageOnDownload: false, failQueries: 0 };
  const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }), { headers: { "content-type": "application/json" } });
  const kieFetch = (async (url: string | URL) => {
    if (String(url).endsWith("/createTask")) { fake.creates++; return json({ taskId: "task-1" }); }
    fake.queries++;
    if (fake.failQueries > 0) { fake.failQueries--; return new Response("{}", { status: 503 }); }
    return fake.ready
      ? json({ taskId: "task-1", state: "success", resultJson: JSON.stringify({ resultUrls: ["https://fixture.invalid/a.png"] }) })
      : json({ taskId: "task-1", state: "generating" });
  }) as typeof fetch;
  const holder: { fx?: EngineFixture } = {};
  const kieDownloadImage = async () => {
    fake.downloads++;
    // The bytes arrive, and then the result directory stops accepting files: nothing can be staged, so no intent is recorded.
    if (fake.breakStorageOnDownload) chmodSync(holder.fx!.generatedDir, 0o500);
    return new Uint8Array(png);
  };
  const fx = await engineFixture({ ...(hooks ? { hooks } : {}), context: { kieApiKey: "kie-fixture", kiePollDelayMs: 5, kieFetch, kieDownloadImage } });
  holder.fx = fx;
  fixtures.push(fx);
  // A regular file where the recovery folder should be: every write below it fails with ENOTDIR.
  if (recovery === "unusable") await writeFile(join(fx.dir, "recovery"), "not a directory");
  return { fx, fake, png };
}

function fakeRes() {
  const res = { headersSent: false, writableEnded: false, statusCode: 0, body: undefined as unknown,
    status(code: number) { res.statusCode = code; return res; },
    json(value: unknown) { res.body = value; res.writableEnded = true; res.headersSent = true; return res; },
    setHeader() { return res; }, writeHead() { return res; }, write() { return true; }, end() { res.writableEnded = true; return res; } };
  return res;
}

async function startRun(fx: EngineFixture, sess: ReturnType<EngineFixture["session"]>, requestId: string) {
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId,
    body: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", format: "png", async: true },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  assert.equal(outcome.kind, "created", JSON.stringify(outcome));
  const created = outcome as Extract<typeof outcome, { kind: "created" }>;
  const { launchNodeRun } = await import("../lib/engine/launch.ts");
  const done = launchNodeRun({ ctx: fx.ctx, core: fx.core, run: created.run, attempt: created.attempt!, step: created.step, rawPrompt: "a blue square",
    res: fakeRes() as never, mode: { async: true, stream: false }, startedAt: Date.now(), accepted: { requestId } });
  return { created, done };
}

const attemptOf = (fx: EngineFixture, id: string) => fx.modules.ledger.getAttempt(fx.core.db, id)!;
const holdOf = (fx: EngineFixture, sess: { sessionId: string; nodeId: string }) => fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId);
const until = async (condition: () => boolean, what: string) => {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/** The user's "look again" on a parked KIE attempt, the way the route does it: reconcile, take the attempt over, GET-only lookup. */
async function lookAgain(fx: EngineFixture, attemptId: string, requestId: string) {
  const result = await fx.core.reconcile(attemptId);
  assert.equal(result?.action, "needs-lookup", JSON.stringify(result));
  assert.ok(fx.core.beginLookup(attemptId));
  await startKieLookup(fx.ctx, fx.core, requestId, attemptId);
}

async function assertStoredFromKie(fx: EngineFixture, id: string) {
  const settled = attemptOf(fx, id);
  assert.equal(settled.status, "succeeded");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, settled.resultFilename!))), settled.resultSha256);
}

test("a cancel after the KIE task was accepted parks the attempt for a lookup; the lookup brings the result back with GET only", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.ready = false;
  const { created, done } = await startRun(fx, sess, "kie-cancel");
  const id = created.attempt!.id;
  await until(() => attemptOf(fx, id).status === "accepted", "the task to be accepted");
  fx.modules.inflight.abortJob("kie-cancel");
  await done;
  const parked = attemptOf(fx, id);
  assert.deepEqual([parked.status, parked.stage, parked.reasonCode, parked.providerTaskId], ["accepted", "resume-pending", "CANCELED_AFTER_SUBMIT", "task-1"]);
  const hold = holdOf(fx, sess)!;
  assert.deepEqual([hold.kind, hold.attemptId, hold.reconcilable], ["uncertain", id, true], "the node stays held: KIE may bill the task");

  fake.ready = true;
  await lookAgain(fx, id, "kie-cancel");
  await assertStoredFromKie(fx, id);
  assert.equal(fake.creates, 1, "the lookup never sends createTask");
  assert.equal(holdOf(fx, sess), null);
});

test("the user's 'look again' lifts the cancel marks whatever the attempt's reason code is: a result received just before a cancel can be fetched again", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.breakStorageOnDownload = true;
  const { created, done } = await startRun(fx, sess, "kie-cancel-late");
  await done;
  const id = created.attempt!.id;
  assert.deepEqual([attemptOf(fx, id).status, attemptOf(fx, id).reasonCode], ["accepted", "RESULT_COMMIT_FAILED"], "parked because the bytes could not be staged");
  // The user's cancel arrives after that (or the job was canceled by another path): the marks are set although the reason code is not the cancel's.
  fx.modules.inflight.abortJob("kie-cancel-late");
  const { createDbKieTaskStore } = await import("../lib/kie/dbTaskStore.ts");
  assert.equal((await createDbKieTaskStore().read("kie-cancel-late"))?.canceled, true);
  chmodSync(fx.generatedDir, 0o700);
  fake.breakStorageOnDownload = false;
  await lookAgain(fx, id, "kie-cancel-late");
  await assertStoredFromKie(fx, id);
  assert.equal(fake.creates, 1);
});

test("a lookup that settles nothing puts the cancel mark back, so a restart does not resume what the user stopped", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.ready = false;
  const { created, done } = await startRun(fx, sess, "kie-cancel-again");
  const id = created.attempt!.id;
  await until(() => attemptOf(fx, id).status === "accepted", "the task to be accepted");
  fx.modules.inflight.abortJob("kie-cancel-again");
  await done;
  const { createDbKieTaskStore } = await import("../lib/kie/dbTaskStore.ts");
  assert.equal((await createDbKieTaskStore().read("kie-cancel-again"))?.canceled, true);
  // KIE does not answer the lookup (HTTP errors): it ends without a result.
  fake.failQueries = 99;
  const result = await fx.core.reconcile(id);
  assert.equal(result?.action, "needs-lookup");
  assert.ok(fx.core.beginLookup(id));
  await startKieLookup(fx.ctx, fx.core, "kie-cancel-again", id);
  assert.ok(fake.queries >= 1, "the lookup did ask KIE (the mark had been lifted)");
  const parked = attemptOf(fx, id);
  assert.deepEqual([parked.status, parked.stage], ["accepted", "resume-pending"], "nothing was settled, so it is parked again");
  assert.equal((await createDbKieTaskStore().read("kie-cancel-again"))?.canceled, true, "and the mark is back");
  assert.equal(fake.creates, 1);
});

test("a KIE result downloaded but not storable before the intent: the attempt stays accepted and parked, and 'look again' fetches it with GET", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.breakStorageOnDownload = true;
  const { created, done } = await startRun(fx, sess, "kie-pre");
  await done;
  const id = created.attempt!.id;
  const parked = attemptOf(fx, id);
  assert.deepEqual([parked.status, parked.stage, parked.reasonCode, parked.commitIntent], ["accepted", "resume-pending", "RESULT_COMMIT_FAILED", null]);
  const hold = holdOf(fx, sess)!;
  assert.deepEqual([hold.kind, hold.attemptId, hold.reconcilable], ["uncertain", id, true]);

  chmodSync(fx.generatedDir, 0o700);
  fake.breakStorageOnDownload = false;
  await lookAgain(fx, id, "kie-pre");
  await assertStoredFromKie(fx, id);
  assert.equal(fake.creates, 1);
  assert.equal(holdOf(fx, sess), null);
});

test("the same parked attempt is picked up by the next start's resume, with GET only", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.breakStorageOnDownload = true;
  const { created, done } = await startRun(fx, sess, "kie-pre-restart");
  await done;
  const id = created.attempt!.id;
  chmodSync(fx.generatedDir, 0o700);
  fake.breakStorageOnDownload = false;
  const next = fx.restart();
  const report = await next.recover();
  assert.deepEqual(report.resumable.map((entry) => entry.id), [id], "the restart parks it for a lookup instead of settling it unknown");
  assert.equal(attemptOf(fx, id).status, "accepted");
  const { resumeKieJob } = await import("../lib/kie/recovery.ts");
  await resumeKieJob(fx.ctx, "kie-pre-restart");
  await assertStoredFromKie(fx, id);
  assert.equal(fake.creates, 1);
});

test("a recovery pass that fails on a KIE attempt with a task id parks it instead of settling it unknown", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.breakStorageOnDownload = true;
  const { created, done } = await startRun(fx, sess, "kie-recov");
  await done;
  const id = created.attempt!.id;
  chmodSync(fx.generatedDir, 0o700);
  // Make it look like the app died halfway through committing: an intent exists and the owner is gone.
  const intentFile = join(fx.generatedDir, "n_never.png");
  fx.modules.ledger.patchAttempt(fx.core.db, id, ["accepted"], { stage: "committing", commitIntent: {
    image: { staging: join(fx.generatedDir, ".staging-x"), final: intentFile, sha256: "00", bytes: 1 },
    sidecar: { staging: join(fx.generatedDir, ".staging-y"), final: `${intentFile}.json`, sha256: "00", bytes: 1 } } });
  chmodSync(fx.generatedDir, 0o000);
  const next = fx.restart();
  try {
    const report = await next.recover();
    chmodSync(fx.generatedDir, 0o700);
    const attempt = attemptOf(fx, id);
    assert.deepEqual([attempt.status, attempt.stage], ["accepted", "resume-pending"], JSON.stringify(report.settled.map((entry) => entry.how)));
    assert.equal(attempt.reasonCode, "RECOVERY_FAILED");
    assert.deepEqual(report.resumable.map((entry) => entry.id), [id]);
    assert.equal(holdOf(fx, sess)?.kind, "uncertain");
  } finally {
    chmodSync(fx.generatedDir, 0o700);
  }
});

test("'look again' on a parked KIE attempt whose staged files are gone asks the provider instead of ending unknown", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  fake.breakStorageOnDownload = true;
  const { created, done } = await startRun(fx, sess, "kie-gone");
  await done;
  const id = created.attempt!.id;
  chmodSync(fx.generatedDir, 0o700);
  fake.breakStorageOnDownload = false;
  fx.modules.ledger.patchAttempt(fx.core.db, id, ["accepted"], { stage: "commit-failed", commitIntent: {
    image: { staging: join(fx.generatedDir, ".staging-gone-a"), final: join(fx.generatedDir, "gone.png"), sha256: "aa", bytes: 1 },
    sidecar: { staging: join(fx.generatedDir, ".staging-gone-b"), final: join(fx.generatedDir, "gone.png.json"), sha256: "bb", bytes: 1 } } });
  assert.ok(!existsSync(join(fx.generatedDir, ".staging-gone-a")));
  const result = await fx.core.reconcile(id);
  assert.equal(result?.action, "needs-lookup", "no evidence on disk, but the task id can still be asked");
  assert.equal(attemptOf(fx, id).status, "accepted");
  assert.ok(fx.core.beginLookup(id));
  await startKieLookup(fx.ctx, fx.core, "kie-gone", id);
  await assertStoredFromKie(fx, id);
  assert.equal(fake.creates, 1);
});

test("a lane that cannot be asked again keeps the old rule when the bytes could not be kept anywhere: a result that could not even be staged ends unknown", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  await writeFile(join(fx.dir, "recovery"), "not a directory");
  const sess = fx.session();
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "oauth-pre",
    body: { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  const id = (outcome as Extract<typeof outcome, { kind: "created" }>).attempt!.id;
  chmodSync(fx.generatedDir, 0o500);
  const driven = await fx.core.drive({ attemptId: id, driver: fx.fake.driver("p"), signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir });
  chmodSync(fx.generatedDir, 0o700);
  assert.equal(driven.state, "unknown");
  assert.equal(attemptOf(fx, id).reasonCode, "RESULT_COMMIT_FAILED");
  assert.equal(attemptOf(fx, id).status, "unknown", "nothing can bring those bytes back");
});

test("the same failure with a working recovery folder keeps the result of a lane that cannot be asked again: the attempt stays open, and 'look again' publishes it with no second call", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session();
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "oauth-kept",
    body: { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  const id = (outcome as Extract<typeof outcome, { kind: "created" }>).attempt!.id;
  chmodSync(fx.generatedDir, 0o500);
  const driven = await fx.core.drive({ attemptId: id, driver: fx.fake.driver("p"), signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir });
  chmodSync(fx.generatedDir, 0o700);
  assert.equal(driven.state, "commit-pending", "the bytes exist, in the recovery folder");
  assert.deepEqual([attemptOf(fx, id).status, attemptOf(fx, id).stage], ["submitting", "commit-failed"]);
  assert.equal(holdOf(fx, sess)?.kind, "uncertain", "held, so nothing else is sent beside paid work");
  const looked = await fx.core.reconcile(id);
  assert.equal(looked?.action, "settled-from-files");
  assert.equal(attemptOf(fx, id).status, "succeeded");
  assert.equal(fx.fake.calls.length, 1);
  assert.equal(holdOf(fx, sess), null);
});

test("a KIE result whose staging cleanup fails afterwards is still a success: the node job reports it and the receipt is marked saved", async () => {
  const holder: { fx?: EngineFixture } = {};
  const { fx } = await setup({ checkpoint(name) { if (name === "commit-linked") chmodSync(holder.fx!.generatedDir, 0o500); } });
  holder.fx = fx;
  const sess = fx.session();
  try {
    const { created, done } = await startRun(fx, sess, "kie-clean");
    await done;
    const attempt = attemptOf(fx, created.attempt!.id);
    assert.equal(attempt.status, "succeeded");
    const { createDbKieTaskStore } = await import("../lib/kie/dbTaskStore.ts");
    const receipt = await createDbKieTaskStore().read("kie-clean");
    assert.equal(receipt?.savedFilename, attempt.resultFilename, "markKieSaved ran: the outcome was reported as succeeded");
    assert.equal(holdOf(fx, sess), null);
  } finally {
    chmodSync(fx.generatedDir, 0o700);
  }
});
