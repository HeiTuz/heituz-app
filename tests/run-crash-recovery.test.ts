import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { executionChildEnv, runIsolatedFixture } from "./_executionTestProcess.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { sha256Hex } from "../lib/atomicPublish.ts";
import type { AttemptRecord } from "../lib/engine/records.ts";

/**
 * Forced termination at each point of a run. The app is a real child process that SIGKILLs
 * itself at the named point (tests/_engineCrashChild.ts); this process then plays the
 * restarted app: a new engine instance on the same database recovers the run.
 *
 * What every scenario asserts, besides its own state: the restarted app made no provider
 * call (it has no provider; recovery takes no driver), the provider log of the dead process
 * did not grow, and files that existed before the crash are byte-identical afterwards.
 */

const CHILD = fileURLToPath(new URL("./_engineCrashChild.ts", import.meta.url));
const dirs: string[] = [];
const fixtures: EngineFixture[] = [];
const nativeFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = nativeFetch;
  for (const fx of fixtures) await fx.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Crashed {
  fx: EngineFixture;
  dir: string;
  ids: { sessionId: string; runId: string; attemptId: string; requestId: string };
  providerCalls: () => string[];
}

async function crashAt(point: string, extra: Record<string, string> = {}): Promise<Crashed> {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-crash-"));
  dirs.push(dir);
  const run = await runIsolatedFixture(CHILD, {
    args: ["--import", "tsx", CHILD], timeoutMs: 60_000,
    env: { ...executionChildEnv(), CRASH_DIR: dir, CRASH_POINT: point, ...extra },
  });
  assert.equal(run.timedOut, false, run.output);
  assert.equal(run.leaked, false);
  assert.equal(run.signal, "SIGKILL", `the child must die at "${point}": ${run.output}`);
  assert.equal(existsSync(join(dir, "completed-without-crash")), false);
  const fx = await engineFixture({ dir });
  fixtures.push(fx);
  const ids = JSON.parse(readFileSync(join(dir, "ids-req-crash.json"), "utf8"));
  const providerCalls = () => (existsSync(join(dir, "provider-calls.log")) ? readFileSync(join(dir, "provider-calls.log"), "utf8").split("\n").filter(Boolean) : []);
  return { fx, dir, ids, providerCalls };
}

const attempt = (c: Crashed): AttemptRecord => c.fx.modules.ledger.getAttempt(c.fx.core.db, c.ids.attemptId)!;
const run = (c: Crashed) => c.fx.modules.ledger.getRun(c.fx.core.db, c.ids.runId)!;
const stagingLeft = async (c: Crashed) => (await readdir(join(c.dir, "generated"))).filter((name) => name.startsWith(".staging-"));

/** Restart the app and recover; then also "reopen": recover again and read everything back. */
async function restartAndRecover(c: Crashed) {
  globalThis.fetch = (() => { throw new Error("the restarted app must not call any provider"); }) as typeof fetch;
  const restarted = c.fx.restart();
  const report = await restarted.recover();
  const again = await restarted.recover();
  assert.deepEqual(again.settled, [], "a second recovery pass finds nothing left to settle");
  c.fx.modules.ledger.listRuns(restarted.db, { sessionId: c.ids.sessionId });
  return { report, restarted };
}

test("killed after the plan was stored, before submitting: failed as not sent, nothing resubmitted", async () => {
  const c = await crashAt("run-created");
  assert.equal(attempt(c).status, "planned");
  const { report } = await restartAndRecover(c);
  assert.equal(attempt(c).status, "failed");
  assert.equal(attempt(c).reasonCode, "ENGINE_INTERRUPTED_BEFORE_SUBMIT");
  assert.equal(run(c).status, "failed");
  assert.deepEqual(report.settled.map((entry) => entry.how), ["failed-before-submit"]);
  assert.deepEqual(c.providerCalls(), []);
  assert.deepEqual(await readdir(join(c.dir, "generated")), ["n_parent.png", "n_parent.png.json"]);
});

test("killed right after 'submitting' was committed, before the request left: unknown (it cannot be told apart), not resubmitted", async () => {
  const c = await crashAt("submitting-committed");
  assert.equal(attempt(c).status, "submitting", "the row was committed before the provider would have been called");
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "unknown");
  assert.equal(attempt(c).reasonCode, "ENGINE_RESTARTED_DURING_SUBMISSION");
  assert.equal(run(c).status, "unknown");
  assert.deepEqual(c.providerCalls(), [], "the dead process never reached the provider");
});

test("killed after the provider received the request: unknown, and the single provider call is the only one", async () => {
  const c = await crashAt("provider-sent");
  assert.deepEqual(c.providerCalls(), ["dispatch"]);
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "unknown");
  assert.equal(attempt(c).reasonCode, "ENGINE_RESTARTED_DURING_SUBMISSION");
  assert.deepEqual(c.providerCalls(), ["dispatch"], "recovery and reopening made no further call");
  assert.deepEqual((await readdir(join(c.dir, "generated"))).filter((name) => !name.startsWith("n_parent")), []);
});

test("killed while downloading on a lane that cannot be looked up again: unknown, with the task id kept as evidence", async () => {
  const c = await crashAt("downloading");
  assert.equal(attempt(c).status, "accepted");
  assert.equal(attempt(c).providerTaskId, "task-crash");
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "unknown");
  assert.equal(attempt(c).reasonCode, "ENGINE_RESTARTED_NOT_RECONCILABLE");
  assert.equal(attempt(c).providerTaskId, "task-crash");
  assert.deepEqual(c.providerCalls(), ["dispatch"]);
});

test("killed while downloading on a reconcile-capable lane: stays accepted and is completed by a lookup, never a resubmission", async () => {
  const c = await crashAt("downloading", { CRASH_PROVIDER: "kie" });
  assert.equal(attempt(c).supportsReconcile, true);
  const { report, restarted } = await restartAndRecover(c);
  assert.equal(attempt(c).status, "accepted");
  assert.deepEqual(report.resumable.map((entry) => entry.id), [c.ids.attemptId]);
  assert.deepEqual(report.settled, []);
  // The resume: look the task up (GET-only) and publish what it holds.
  const png = await tinyPng();
  const lookups: string[] = [];
  assert.equal(restarted.adopt(c.ids.attemptId), true);
  const outcome = await restarted.drive({ attemptId: c.ids.attemptId, resume: true, signal: new AbortController().signal, isCanceled: () => false,
    generatedDir: join(c.dir, "generated"), driver: { dispatch: async (io) => {
      lookups.push(io.taskId ?? "");
      return { b64: png.toString("base64"), ext: "png", meta: { prompt: "p" } };
    } } });
  assert.equal(outcome.state, "succeeded");
  assert.deepEqual(lookups, ["task-crash"]);
  assert.equal(attempt(c).status, "succeeded");
  assert.deepEqual(c.providerCalls(), ["dispatch"], "no second submission");
});

test("killed with the result in memory, before it was saved: unknown", async () => {
  const c = await crashAt("provider-returned");
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "unknown");
  assert.deepEqual(c.providerCalls(), ["dispatch"]);
  assert.deepEqual(await stagingLeft(c), []);
});

test("killed during the commit after the intent was recorded: the staged files are linked and the run succeeds without the provider", async () => {
  const c = await crashAt("commit-intent-recorded");
  const before = attempt(c);
  assert.equal(before.stage, "committing");
  assert.equal((await stagingLeft(c)).length, 2, "image and sidecar are staged");
  await restartAndRecover(c);
  const after = attempt(c);
  assert.equal(after.status, "succeeded");
  assert.equal(after.stage, "recovered");
  const image = await readFile(join(c.dir, "generated", after.resultFilename!));
  assert.equal(sha256Hex(image), after.resultSha256, "the published file is the staged one");
  assert.deepEqual(await stagingLeft(c), []);
  assert.equal(run(c).status, "succeeded");
  assert.deepEqual(c.providerCalls(), ["dispatch"]);
});

test("killed after the files were linked, before the ledger said succeeded: the ledger catches up from the files", async () => {
  const c = await crashAt("commit-linked");
  assert.equal(attempt(c).status, "submitting");
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "succeeded");
  assert.equal(sha256Hex(await readFile(join(c.dir, "generated", attempt(c).resultFilename!))), attempt(c).resultSha256);
  assert.deepEqual(await stagingLeft(c), []);
  assert.deepEqual(c.providerCalls(), ["dispatch"]);
});

test("a commit whose staged files are gone is finished from the provider's bytes kept in the recovery folder", async () => {
  const c = await crashAt("commit-intent-recorded");
  const intent = attempt(c).commitIntent!;
  assert.equal(existsSync(join(c.dir, "recovery", c.ids.attemptId, "manifest.json")), true, "the bytes were kept before anything was staged");
  rmSync(intent.image.staging);
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "succeeded");
  assert.equal(attempt(c).stage, "recovered");
  assert.equal(sha256Hex(await readFile(join(c.dir, "generated", attempt(c).resultFilename!))), attempt(c).resultSha256);
  assert.equal(existsSync(join(c.dir, "recovery", c.ids.attemptId)), false, "the recovery copy goes once the ledger holds the result");
  assert.deepEqual(c.providerCalls(), ["dispatch"], "no second call");
});

test("a commit whose staged files and recovery copy are both gone cannot be proven, so it is unknown and nothing is invented", async () => {
  const c = await crashAt("commit-intent-recorded");
  const intent = attempt(c).commitIntent!;
  rmSync(intent.image.staging);
  rmSync(join(c.dir, "recovery"), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "unknown");
  assert.equal(attempt(c).reasonCode, "ENGINE_COMMIT_EVIDENCE_MISSING");
  assert.equal(existsSync(intent.image.final), false);
});

test("a different file at the result name is left untouched, and the result is published under a free name from the recovery copy", async () => {
  const c = await crashAt("commit-intent-recorded");
  const intent = attempt(c).commitIntent!;
  await writeFile(intent.image.final, "someone else's file");
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "succeeded");
  assert.equal(await readFile(intent.image.final, "utf8"), "someone else's file");
  assert.notEqual(attempt(c).resultFilename, intent.image.final.split("/").pop());
  assert.equal(sha256Hex(await readFile(join(c.dir, "generated", attempt(c).resultFilename!))), attempt(c).resultSha256);
});

test("a different file at the result name with no recovery copy: left untouched, and the attempt is unknown", async () => {
  const c = await crashAt("commit-intent-recorded");
  const intent = attempt(c).commitIntent!;
  await writeFile(intent.image.final, "someone else's file");
  rmSync(join(c.dir, "recovery"), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await restartAndRecover(c);
  assert.equal(attempt(c).status, "unknown");
  assert.equal(await readFile(intent.image.final, "utf8"), "someone else's file");
});

test("earlier results and the edit source are preserved byte for byte through a crash and recovery", async () => {
  const c = await crashAt("provider-sent", { CRASH_PRIOR: "1", CRASH_EDIT: "1" });
  const generated = join(c.dir, "generated");
  const prior = JSON.parse(readFileSync(join(c.dir, "ids-req-prior.json"), "utf8")) as { attemptId: string };
  const priorAttempt = c.fx.modules.ledger.getAttempt(c.fx.core.db, prior.attemptId)!;
  assert.equal(priorAttempt.status, "succeeded");
  const snapshot = async () => ({
    prior: await readFile(join(generated, priorAttempt.resultFilename!)),
    priorSidecar: await readFile(join(generated, `${priorAttempt.resultFilename}.json`)),
    source: await readFile(join(generated, "n_parent.png")),
  });
  const before = await snapshot();
  assert.equal(sha256Hex(before.prior), priorAttempt.resultSha256);
  await restartAndRecover(c);
  const after = await snapshot();
  assert.deepEqual(after, before);
  assert.equal(c.fx.modules.ledger.getAttempt(c.fx.core.db, prior.attemptId)!.status, "succeeded");
  assert.equal(attempt(c).status, "unknown");
  assert.deepEqual(c.providerCalls(), ["dispatch", "dispatch"], "one call per run, none from recovery");
});

test("after a restart the job registry reports the unknown outcome with the code the UI already handles, and a before-submit failure as a plain failure", async () => {
  const unknown = await crashAt("provider-sent");
  unknown.fx.modules.inflight.startJob({ requestId: "req-crash", kind: "node", prompt: "p" });
  const restarted = unknown.fx.restart();
  const { runLedgerRecovery } = await import("../lib/engine/service.ts");
  await runLedgerRecovery(restarted);
  const terminal = unknown.fx.modules.inflight.listTerminalJobs().find((job) => job.requestId === "req-crash")!;
  assert.equal(terminal.status, "error");
  assert.equal(terminal.errorCode, "JOB_TRACKING_TIMEOUT");
  assert.equal(terminal.meta.outcome, "unknown");
  assert.equal(unknown.fx.modules.inflight.listJobs().length, 0, "the restored job no longer lingers as running");

  const notSent = await crashAt("run-created");
  notSent.fx.modules.inflight.startJob({ requestId: "req-crash", kind: "node", prompt: "p" });
  await runLedgerRecovery(notSent.fx.restart());
  const failed = notSent.fx.modules.inflight.listTerminalJobs().find((job) => job.requestId === "req-crash")!;
  assert.equal(failed.errorCode, "ENGINE_INTERRUPTED_BEFORE_SUBMIT");
});
