import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import fsPromises from "node:fs/promises";
import { after, test, type TestContext } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import type { EngineCheckpoint, StepDriver } from "../lib/engine/core.ts";
import type { SubmitOutcome } from "../lib/engine/submit.ts";
import { sha256Hex } from "../lib/atomicPublish.ts";

/**
 * A result the provider has delivered may have been paid for, so it is never thrown away:
 * not by a failure while it is stored, not by a cancel that arrives after it, not by a process
 * that settled the attempt as unknown in the meantime. Each test counts provider calls: all of
 * these recover with ZERO further calls.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

type Created = Extract<SubmitOutcome, { kind: "created" }>;

async function setup(hooks?: { checkpoint?(name: EngineCheckpoint, info: { attemptId: string }): void | Promise<void> }) {
  const fx = await engineFixture(hooks ? { hooks } : {});
  fixtures.push(fx);
  const sess = fx.session();
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "req-preserve",
    body: { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  assert.equal(outcome.kind, "created");
  return { fx, sess, run: outcome as Created };
}

const attemptOf = (fx: EngineFixture, id: string) => fx.modules.ledger.getAttempt(fx.core.db, id)!;
const staging = async (fx: EngineFixture) => (await readdir(fx.generatedDir)).filter((name) => name.startsWith(".staging-"));
const drive = (fx: EngineFixture, created: Created, driver: StepDriver, isCanceled = () => false) =>
  fx.core.drive({ attemptId: created.attempt!.id, driver, signal: new AbortController().signal, isCanceled, generatedDir: fx.generatedDir });

function linkFails(t: TestContext, code: string) {
  t.mock.method(fsPromises, "link", async () => { throw Object.assign(new Error(`${code}: link failed`), { code }); });
  syncBuiltinESMExports();
  t.after(() => syncBuiltinESMExports());
}

test("a failure after the commit intent was recorded keeps the staged result: the attempt stays open, holds the node, and the next start finishes it with no provider call", async () => {
  let failOnce = true;
  const { fx, sess, run } = await setup({ checkpoint(name) { if (name === "commit-intent-recorded" && failOnce) { failOnce = false; throw new Error("disk went away"); } } });
  const outcome = await drive(fx, run, fx.fake.driver("p"));
  assert.equal(outcome.state, "commit-pending");
  const attempt = attemptOf(fx, run.attempt!.id);
  assert.equal(attempt.status, "submitting", "not settled: the result still exists");
  assert.equal(attempt.stage, "commit-failed");
  assert.equal(attempt.reasonCode, "RESULT_COMMIT_FAILED");
  assert.equal((await staging(fx)).length, 2, "the image and its sidecar are still staged - they ARE the paid result");
  assert.equal((await readdir(fx.generatedDir)).includes(basename(attempt.commitIntent!.image.final)), false, "nothing published yet");
  assert.deepEqual([attempt.resultFilename, attempt.resultSha256], [null, null], "the result columns mean 'verified result': they stay empty until the ledger says succeeded");
  const hold = fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId)!;
  assert.deepEqual([hold.kind, hold.reconcilable], ["uncertain", true], "no second call may be opened beside it, and it can be looked at again");
  assert.equal(fx.fake.calls.length, 1);

  const restarted = fx.restart();
  const report = await restarted.recover();
  assert.deepEqual(report.settled.map((entry) => entry.how), ["commit-linked-from-staging"]);
  const done = attemptOf(fx, run.attempt!.id);
  assert.equal(done.status, "succeeded");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, done.resultFilename!))), done.resultSha256, "the published file is the staged result");
  assert.deepEqual(await staging(fx), [], "staging is cleaned only after the ledger says succeeded");
  assert.equal(fx.fake.calls.length, 1, "the provider was not asked again");
});

test("'look again' on a result that failed to be stored finishes the commit from the staged files, in the running app", async () => {
  let failOnce = true;
  const { fx, run } = await setup({ checkpoint(name) { if (name === "commit-linked" && failOnce) { failOnce = false; throw new Error("fsync failed"); } } });
  assert.equal((await drive(fx, run, fx.fake.driver("p"))).state, "commit-pending");
  const result = await fx.core.reconcile(run.attempt!.id);
  assert.equal(result?.action, "settled-from-files");
  assert.equal(attemptOf(fx, run.attempt!.id).status, "succeeded");
  assert.equal(fx.fake.calls.length, 1);
  assert.deepEqual(await staging(fx), []);
  assert.equal((await fx.core.reconcile(run.attempt!.id))?.action, "already-final");
});

test("a commit that cannot be finished (a different file took the name) keeps the paid bytes, and 'look again' publishes them under a free name", async () => {
  let blockOnce = true;
  const { fx, run } = await setup({ async checkpoint(name) {
    if (name === "commit-intent-recorded" && blockOnce) {
      blockOnce = false;
      const intent = attemptOf(fx, run.attempt!.id).commitIntent!;
      await writeFile(intent.image.final, "someone else's file");
    }
  } });
  assert.equal((await drive(fx, run, fx.fake.driver("p"))).state, "commit-pending");
  const intent = attemptOf(fx, run.attempt!.id).commitIntent!;
  assert.equal((await staging(fx)).length, 2);
  assert.equal((await readdir(join(fx.dir, "recovery", run.attempt!.id))).includes("manifest.json"), true, "the provider's bytes are also kept in the recovery folder");
  const looked = await fx.core.reconcile(run.attempt!.id);
  assert.equal(looked?.action, "settled-from-files");
  const settled = attemptOf(fx, run.attempt!.id);
  assert.equal(settled.status, "succeeded");
  assert.equal(await readFile(intent.image.final, "utf8"), "someone else's file", "the other file is untouched");
  assert.notEqual(settled.resultFilename, basename(intent.image.final), "the result took a free name instead");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, settled.resultFilename!))), settled.resultSha256);
  assert.equal((await staging(fx)).length, 0, "nothing is left behind");
  await assert.rejects(readdir(join(fx.dir, "recovery", run.attempt!.id)), /ENOENT/, "the recovery copy goes once the ledger holds the result");
});

test("when the library cannot be written at all the paid bytes survive in the recovery folder, and a later look publishes them", async (t) => {
  const { fx, run } = await setup();
  const blocked = join(fx.dir, "library-gone");
  await writeFile(blocked, "a file where the library folder should be");
  // The library is a path below a regular file: every write to it fails with ENOTDIR.
  const brokenDir = join(blocked, "generated");
  const driveInto = (dir: string) => fx.core.drive({ attemptId: run.attempt!.id, driver: fx.fake.driver("p"), signal: new AbortController().signal,
    isCanceled: () => false, generatedDir: dir });
  const outcome = await driveInto(brokenDir);
  assert.equal(outcome.state, "commit-pending", "not unknown, not failed: the result exists");
  assert.equal(attemptOf(fx, run.attempt!.id).stage, "commit-failed");
  assert.equal(fx.fake.calls.length, 1);
  assert.equal((await readdir(join(fx.dir, "recovery", run.attempt!.id))).includes("manifest.json"), true);
  t.diagnostic("library restored");
  const looked = await fx.core.reconcile(run.attempt!.id);
  assert.equal(looked?.action, "settled-from-files");
  const settled = attemptOf(fx, run.attempt!.id);
  assert.equal(settled.status, "succeeded");
  assert.equal(fx.fake.calls.length, 1, "no second provider call, ever");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, settled.resultFilename!))), settled.resultSha256);
});

test("on a filesystem without hard links the whole commit still succeeds through the same-directory copy", async (t) => {
  const { fx, run } = await setup();
  linkFails(t, "EXDEV");
  const outcome = await drive(fx, run, fx.fake.driver("p"));
  assert.equal(outcome.state, "succeeded");
  const attempt = attemptOf(fx, run.attempt!.id);
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, attempt.resultFilename!))), attempt.resultSha256);
  assert.deepEqual((await readdir(fx.generatedDir)).sort(), [attempt.resultFilename, `${attempt.resultFilename}.json`].sort(), "no staging or copy temp file is left");
});

test("a cancel that arrives after the provider answered does not discard the result: it is stored and the attempt says the cancel came too late", async () => {
  const { fx, sess, run } = await setup();
  let canceled = false;
  // The cancel is noticed only after the provider has answered.
  const driver: StepDriver = { dispatch: async (io) => { const result = await fx.fake.driver("p").dispatch(io); canceled = true; return result; } };
  const outcome = await drive(fx, run, driver, () => canceled);
  assert.equal(outcome.state, "succeeded", "not canceled");
  const attempt = attemptOf(fx, run.attempt!.id);
  assert.equal(attempt.status, "succeeded");
  assert.equal(attempt.reasonCode, "CANCEL_AFTER_RESULT");
  assert.match(attempt.reason ?? "", /after the provider's result had been received/);
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, attempt.resultFilename!))), attempt.resultSha256);
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId), null);
});

test("a cancel that arrives while the provider is still working cannot claim the work was not done: the attempt is unknown", async () => {
  const { fx, sess, run } = await setup();
  const controller = new AbortController();
  let canceled = false;
  const driver: StepDriver = { dispatch: async () => { canceled = true; controller.abort(); throw Object.assign(new Error("aborted"), { name: "AbortError" }); } };
  const outcome = await fx.core.drive({ attemptId: run.attempt!.id, driver, signal: controller.signal, isCanceled: () => canceled, generatedDir: fx.generatedDir });
  assert.equal(outcome.state, "unknown");
  const attempt = attemptOf(fx, run.attempt!.id);
  assert.deepEqual([attempt.status, attempt.reasonCode], ["unknown", "CANCELED_AFTER_SUBMIT"]);
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId)?.kind, "uncertain");
});

test("a process that settled the attempt as unknown meanwhile does not cost the result: the owner's commit turns it into succeeded", async () => {
  const { fx, run } = await setup();
  const driver: StepDriver = { dispatch: async (io) => {
    // Another process judged this owner dead and settled the attempt (a wrong call: the owner was only suspended).
    const elsewhere = fx.restart();
    await elsewhere.recover();
    return fx.fake.driver("p").dispatch(io);
  } };
  const outcome = await drive(fx, run, driver);
  assert.equal(attemptOf(fx, run.attempt!.id).status, "succeeded", "the late, verified result is attributed to its attempt");
  assert.equal(outcome.state, "succeeded");
  assert.equal(fx.modules.ledger.getRun(fx.core.db, run.run.id)!.status, "succeeded");
});

test("an unknown attempt with a recorded commit intent is finished by 'look again' (RECOVERY_FAILED is not a dead end)", async () => {
  let failOnce = true;
  const { fx, run } = await setup({ checkpoint(name) { if (name === "commit-intent-recorded" && failOnce) { failOnce = false; throw new Error("boom"); } } });
  await drive(fx, run, fx.fake.driver("p"));
  fx.modules.ledger.transitionAttempt(fx.core.db, { attemptId: run.attempt!.id, from: "submitting", to: "unknown",
    patch: { reasonCode: "RECOVERY_FAILED", reason: "settling failed" } });
  assert.equal(attemptOf(fx, run.attempt!.id).status, "unknown");
  const looked = await fx.core.reconcile(run.attempt!.id);
  assert.equal(looked?.action, "settled-from-files");
  const attempt = attemptOf(fx, run.attempt!.id);
  assert.equal(attempt.status, "succeeded");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, attempt.resultFilename!))), attempt.resultSha256);
  assert.equal(fx.modules.ledger.getRun(fx.core.db, run.run.id)!.status, "succeeded");
});

test("staging copies that cannot be removed after the ledger says succeeded change nothing: the outcome is succeeded and the result is reported", async () => {
  const holder: { fx?: EngineFixture } = {};
  const { fx, sess, run } = await setup({ checkpoint(name) { if (name === "commit-linked") chmodSync(holder.fx!.generatedDir, 0o500); } });
  holder.fx = fx;
  try {
    const outcome = await drive(fx, run, fx.fake.driver("p"));
    assert.equal(outcome.state, "succeeded", "the staging cleanup failed, the result did not");
    const attempt = attemptOf(fx, run.attempt!.id);
    assert.equal(attempt.status, "succeeded");
    assert.equal(sha256Hex(await readFile(join(fx.generatedDir, attempt.resultFilename!))), attempt.resultSha256);
    assert.equal(outcome.state === "succeeded" ? outcome.committed.filename : "", attempt.resultFilename);
    assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId), null);
    assert.equal((await staging(fx)).length, 2, "the leftovers are still there for the orphan sweep");
  } finally {
    chmodSync(fx.generatedDir, 0o700);
  }
});

test("the same for a commit finished by 'look again': leftover staging files are no error", async (t) => {
  let failOnce = true;
  const { fx, run } = await setup({ checkpoint(name) { if (name === "commit-intent-recorded" && failOnce) { failOnce = false; throw new Error("disk went away"); } } });
  await drive(fx, run, fx.fake.driver("p"));
  const staged = new Set((await staging(fx)).map((name) => join(fx.generatedDir, name)));
  const original = fsPromises.unlink;
  let failures = 0;
  // Removing a staging copy fails after the result was linked and the ledger says succeeded.
  t.mock.method(fsPromises, "unlink", async (path: string) => {
    if (staged.has(String(path))) { failures += 1; throw Object.assign(new Error("EACCES: cannot unlink"), { code: "EACCES" }); }
    return original(path);
  });
  syncBuiltinESMExports();
  t.after(() => syncBuiltinESMExports());
  const looked = await fx.core.reconcile(run.attempt!.id);
  assert.equal(looked?.action, "settled-from-files");
  assert.equal(attemptOf(fx, run.attempt!.id).status, "succeeded");
  assert.ok(failures >= 1, "the removal was attempted and failed");
});

test("a cancel that was already in effect before the attempt was submitted is a plain cancel: nothing was sent and the node is free", async () => {
  const { fx, sess, run } = await setup();
  const controller = new AbortController();
  controller.abort();
  let dispatched = 0;
  const driver: StepDriver = { dispatch: async () => { dispatched += 1; throw new Error("must not be called"); } };
  const outcome = await fx.core.drive({ attemptId: run.attempt!.id, driver, signal: controller.signal, isCanceled: () => true, generatedDir: fx.generatedDir });
  assert.equal(outcome.state, "canceled");
  assert.equal(dispatched, 0);
  const attempt = attemptOf(fx, run.attempt!.id);
  assert.deepEqual([attempt.status, attempt.submittedAt, attempt.reasonCode], ["canceled", null, "GENERATION_CANCELED"]);
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId), null);
  assert.equal(fx.fake.calls.length, 0);
});
