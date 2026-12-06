import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { ownerMayBeRunning, ownProcessStartTime, processAlive, processStartTime } from "../lib/engine/processIdentity.ts";
import type { SubmitOutcome } from "../lib/engine/submit.ts";
import { cleanupOrphanStaging } from "../lib/engine/stagingCleanup.ts";

/**
 * Who owns an attempt that is still "in flight", and what happens when that owner is gone.
 * A pid is not an identity (the OS reuses them), so an owner is its pid AND the time that
 * process started. Real child processes stand in for the other app: a live one, a killed one,
 * and a live one that has taken over the pid of a dead owner.
 */

const fixtures: EngineFixture[] = [];
const children: ChildProcess[] = [];
after(async () => {
  for (const child of children) child.kill("SIGKILL");
  for (const fx of fixtures) await fx.close();
});

async function sleeper(): Promise<{ pid: number; startedAt: number | null; kill(): Promise<void> }> {
  const child = spawn("sleep", ["120"], { stdio: "ignore" });
  children.push(child);
  const pid = child.pid!;
  await new Promise((resolve) => setTimeout(resolve, 150));
  return { pid, startedAt: processStartTime(pid), kill: () => new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill("SIGKILL"); }) };
}

type Created = Extract<SubmitOutcome, { kind: "created" }>;

async function setup() {
  const fx = await engineFixture();
  fixtures.push(fx);
  const submit = async (sessionNode: ReturnType<EngineFixture["session"]>, requestId: string, supersedesAttemptId?: string) =>
    fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId, supersedesAttemptId,
      body: { prompt: `harbour ${requestId}`, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
      graph: { sessionId: sessionNode.sessionId, graphVersion: sessionNode.graphVersion, targets: [sessionNode.nodeId], mode: "node" } });
  return { fx, submit };
}

/** A submitting attempt that belongs to another app instance with the given pid and start time. */
async function foreignAttempt(fx: EngineFixture, created: Created, owner: { pid: number; startedAt: number | null }) {
  fx.core.beginSubmission(created.attempt!.id);
  fx.modules.ledger.patchAttempt(fx.core.db, created.attempt!.id, ["submitting"],
    { ownerPid: owner.pid, ownerInstance: "instance-of-another-app", ownerStartedAt: owner.startedAt });
  return created.attempt!.id;
}

const statusOf = (fx: EngineFixture, id: string) => fx.modules.ledger.getAttempt(fx.core.db, id)!.status;

test("the engine records when its own process started, without launching anything, in terms a later reader can compare", () => {
  const own = ownProcessStartTime();
  assert.ok(own !== null && Math.abs(own - (Date.now() - process.uptime() * 1000)) < 5_000, "it is when this process really started");
  const asOthersSeeIt = processStartTime(process.pid);
  if (asOthersSeeIt === null) return; // a platform without `ps`: the owner is then the pid alone
  assert.ok(Math.abs(own! - asOthersSeeIt) <= 3_000, `a reader using ps sees the same moment (${own} vs ${asOthersSeeIt})`);
  assert.equal(ownerMayBeRunning({ ownerPid: process.pid, ownerStartedAt: own }), true, "so the engine recognises its own attempts");
});

test("an owner is running only if its pid exists AND started when the attempt says; unsure answers favour 'running'", () => {
  const me = { ownerPid: process.pid, ownerStartedAt: Date.now() - 60_000 };
  assert.equal(ownerMayBeRunning({ ...me }, () => me.ownerStartedAt), true, "same pid, same start time");
  assert.equal(ownerMayBeRunning({ ...me }, () => me.ownerStartedAt + 1_500), true, "within the resolution of ps and of an uptime-based start");
  assert.equal(ownerMayBeRunning({ ...me }, () => me.ownerStartedAt + 3 * 24 * 3600_000), false, "same pid, started days later: a recycled pid");
  assert.equal(ownerMayBeRunning({ ownerPid: process.pid, ownerStartedAt: null }, () => 0), true, "no recorded start time (an older row): the pid alone");
  assert.equal(ownerMayBeRunning({ ...me }, () => null), true, "start time unreadable: do not settle a live process's attempt");
  assert.equal(ownerMayBeRunning({ ownerPid: 0x3ffff0, ownerStartedAt: me.ownerStartedAt }, () => me.ownerStartedAt), false, "no such pid");
  assert.equal(processAlive(process.pid), true);
});

test("a live owner with the recorded start time is left alone; the same pid with another start time (pid reuse) is a dead owner", async () => {
  const { fx, submit } = await setup();
  const other = await sleeper();
  if (other.startedAt === null) return;
  const sess = fx.session();
  const created = (await submit(sess, "req-reuse")) as Created;
  const id = await foreignAttempt(fx, created, { pid: other.pid, startedAt: other.startedAt });

  const alive = await fx.core.recover();
  assert.deepEqual(alive.foreign.map((attempt) => attempt.id), [id], "the real owner is alive");
  assert.equal(statusOf(fx, id), "submitting");
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId)?.kind, "in-progress");

  // The app that wrote this attempt died long ago; the system gave its pid to the process above.
  fx.modules.ledger.patchAttempt(fx.core.db, id, ["submitting"], { ownerStartedAt: other.startedAt - 3 * 24 * 3600_000 });
  const reused = await fx.core.recover();
  assert.deepEqual(reused.foreign, []);
  assert.deepEqual(reused.settled.map((entry) => [entry.attempt.id, entry.how]), [[id, "unknown-during-submission"]]);
  assert.equal(statusOf(fx, id), "unknown", "the old attempt no longer looks owned, and is not resubmitted");
  assert.equal(processAlive(other.pid), true, "the unrelated process was never touched");
});

test("an owner that dies after startup is noticed later, not only at startup: when the node is used, when a run is read, and on a sweep", async () => {
  const { fx, submit } = await setup();
  const service = await import("../lib/engine/service.ts");
  const nodeA = fx.session("na"), nodeB = fx.session("nb"), nodeC = fx.session("nc");
  const owners = [await sleeper(), await sleeper(), await sleeper()];
  if (owners.some((owner) => owner.startedAt === null)) return;
  const ids: string[] = [];
  for (const [index, sess] of [nodeA, nodeB, nodeC].entries()) {
    ids.push(await foreignAttempt(fx, (await submit(sess, `req-late-${index}`)) as Created, { pid: owners[index]!.pid, startedAt: owners[index]!.startedAt }));
  }
  assert.equal((await fx.core.recover()).foreign.length, 3, "at startup all three owners are alive");

  for (const owner of owners) await owner.kill();

  // 1. someone wants to use node A: its dead owner no longer keeps it busy
  const retry = await submit(nodeA, "req-late-retry");
  assert.equal(retry.kind, "uncertain", "settled as unknown (in doubt), not 'in progress' forever");
  assert.equal(statusOf(fx, ids[0]!), "unknown");
  // 2. a client reads run B
  await fx.core.settleDeadOwnersOf(fx.modules.ledger.listAttempts(fx.core.db, { runId: fx.modules.ledger.getAttempt(fx.core.db, ids[1]!)!.runId }));
  assert.equal(statusOf(fx, ids[1]!), "unknown");
  // 3. nobody asks: the periodic sweep finds C
  assert.equal(statusOf(fx, ids[2]!), "submitting");
  await service.runOwnerSweep();
  assert.equal(statusOf(fx, ids[2]!), "unknown");
});

test("one attempt that cannot be settled does not stop the others: it becomes unknown (RECOVERY_FAILED), still reachable by 'look again'", async () => {
  const { fx, submit } = await setup();
  const [good, bad, goodToo] = [fx.session("g1"), fx.session("b1"), fx.session("g2")];
  const ids: string[] = [];
  for (const [index, sess] of [good, bad, goodToo].entries()) {
    const created = (await submit(sess, `req-rec-${index}`)) as Created;
    fx.core.beginSubmission(created.attempt!.id);
    fx.modules.ledger.patchAttempt(fx.core.db, created.attempt!.id, ["submitting"], { ownerPid: process.pid, ownerInstance: "died-with-the-old-app" });
    ids.push(created.attempt!.id);
  }
  // The middle one stopped while saving its result, and its commit intent cannot even be inspected.
  fx.modules.ledger.patchAttempt(fx.core.db, ids[1]!, ["submitting"], { stage: "committing", commitIntent: {
    image: { staging: join(fx.generatedDir, ".staging-x.tmp"), final: join(fx.generatedDir, "bad\0name.png"), sha256: "aa", bytes: 1 },
    sidecar: { staging: join(fx.generatedDir, ".staging-y.tmp"), final: join(fx.generatedDir, "bad\0name.png.json"), sha256: "bb", bytes: 1 } } });

  const report = await fx.core.recover();
  assert.deepEqual(report.settled.map((entry) => [entry.attempt.id, entry.how]).sort(), [
    [ids[0], "unknown-during-submission"], [ids[1], "unknown-recovery-failed"], [ids[2], "unknown-during-submission"],
  ].sort());
  const failed = fx.modules.ledger.getAttempt(fx.core.db, ids[1]!)!;
  assert.equal(failed.status, "unknown");
  assert.equal(failed.reasonCode, "RECOVERY_FAILED");
  assert.ok(failed.reason && failed.reason.length > 0);
  assert.ok(failed.commitIntent, "the evidence it failed on is kept");
  assert.equal(statusOf(fx, ids[0]!), "unknown", "the attempts around it were settled");
  assert.equal(statusOf(fx, ids[2]!), "unknown");
  assert.equal(fx.modules.ledger.findNodeHold(fx.core.db, bad.sessionId, bad.nodeId)?.kind, "uncertain", "the node is not stuck 'in progress', and not free either");
  assert.equal((await submit(bad, "req-rec-plain")).kind, "uncertain", "no retry by one click");
  assert.equal((await fx.core.recover()).settled.length, 0, "a second pass finds nothing left");
  const again = await fx.core.reconcile(ids[1]!);
  assert.equal(again?.action, "still-unknown", "'look again' answers instead of throwing; the disk still cannot be read");
  assert.equal(statusOf(fx, ids[1]!), "unknown");
});

test("a planned attempt whose settling fails is left for the next pass rather than invented into a state it cannot have", async () => {
  const { fx, submit } = await setup();
  const created = (await submit(fx.session("pl"), "req-planned")) as Created;
  fx.modules.ledger.patchAttempt(fx.core.db, created.attempt!.id, ["planned"], { ownerPid: process.pid, ownerInstance: "died-with-the-old-app" });
  const broken = fx.restart();
  fx.core.db.exec("CREATE TRIGGER block_failed BEFORE UPDATE OF status ON attempts WHEN NEW.status = 'failed' BEGIN SELECT RAISE(ABORT, 'blocked for the test'); END");
  const report = await broken.recover();
  assert.deepEqual(report.settled.map((entry) => entry.how), ["recovery-failed-retry-later"]);
  assert.equal(statusOf(fx, created.attempt!.id), "planned");
  fx.core.db.exec("DROP TRIGGER block_failed");
  assert.deepEqual((await broken.recover()).settled.map((entry) => entry.how), ["failed-before-submit"]);
});

async function ageFile(path: string, days: number) {
  const when = new Date(Date.now() - days * 24 * 3600_000);
  await utimes(path, when, when);
}

test("staging files that no commit intent names are removed once they are old enough; named ones and young ones are not", async () => {
  const { fx, submit } = await setup();
  const created = (await submit(fx.session("st"), "req-staging")) as Created;
  fx.core.beginSubmission(created.attempt!.id);
  const dir = fx.generatedDir;
  await mkdir(dir, { recursive: true });
  const named = join(dir, ".staging-named.tmp"), orphanOld = join(dir, ".staging-orphan-old.tmp"), orphanYoung = join(dir, ".staging-orphan-young.tmp");
  const image = join(dir, "n_keep.png");
  for (const path of [named, orphanOld, orphanYoung, image]) await writeFile(path, "bytes");
  for (const path of [named, orphanOld, image]) await ageFile(path, 30);
  fx.modules.ledger.patchAttempt(fx.core.db, created.attempt!.id, ["submitting"], { stage: "committing", commitIntent: {
    image: { staging: named, final: join(dir, "n_x.png"), sha256: "aa", bytes: 5 },
    sidecar: { staging: join(dir, ".staging-gone.tmp"), final: join(dir, "n_x.png.json"), sha256: "bb", bytes: 5 } } });

  const result = await cleanupOrphanStaging(fx.core.db, dir, { minAgeMs: 7 * 24 * 3600_000 });
  assert.deepEqual(result.removed, [".staging-orphan-old.tmp"]);
  assert.deepEqual((await readdir(dir)).sort(), [".staging-named.tmp", ".staging-orphan-young.tmp", "n_keep.png"], "evidence, a possibly live write, and real results stay");
  assert.equal((await stat(named)).isFile(), true);
});

test("the engine clears orphaned staging at startup, using the configured minimum age", async () => {
  const { fx } = await setup();
  const { config } = fx.modules;
  const before = config.engine.stagingOrphanMinAgeMs;
  config.engine.stagingOrphanMinAgeMs = 24 * 3600_000;
  try {
    const orphan = join(fx.generatedDir, ".staging-left-by-a-crash.tmp"), fresh = join(fx.generatedDir, ".staging-in-progress.tmp");
    await writeFile(orphan, "x");
    await writeFile(fresh, "x");
    await ageFile(orphan, 3);
    const service = await import("../lib/engine/service.ts");
    await service.startEngineMaintenance(fx.generatedDir);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && (await readdir(fx.generatedDir)).includes(".staging-left-by-a-crash.tmp")) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual((await readdir(fx.generatedDir)).filter((name) => name.startsWith(".staging-")), [".staging-in-progress.tmp"]);
  } finally {
    config.engine.stagingOrphanMinAgeMs = before;
    (await import("../lib/engine/service.ts")).stopEngineMaintenanceForTests();
  }
});
