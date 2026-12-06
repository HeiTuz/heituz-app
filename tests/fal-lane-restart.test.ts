import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { executionChildEnv, runIsolatedFixture } from "./_executionTestProcess.ts";
import { FakeFalQueue } from "./_fakeFalQueue.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { sha256Hex } from "../lib/atomicPublish.ts";
import { peekProviderReceipt, setRunCoreForTests } from "../lib/engine/service.ts";
import { startFalLookup } from "../lib/fal/lookup.ts";
import { createDbFalReceiptStore } from "../lib/fal/receipt.ts";
import type { RunCore } from "../lib/engine/core.ts";

/**
 * The app killed at every point of a credit-lane (fal id) run. The app is a real child process that SIGKILLs itself at the named point
 * (tests/_falCrashChild.ts, an in-memory queue); this process plays the restarted app: a new engine on the same database recovers the
 * run and, where the queue accepted the work, looks it up with GETs. No POST may be added by the restart.
 */

const CHILD = fileURLToPath(new URL("./_falCrashChild.ts", import.meta.url));
const dirs: string[] = [];
const fixtures: EngineFixture[] = [];
after(async () => {
  for (const fx of fixtures) await fx.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Crashed {
  fx: EngineFixture;
  /** The restarted app's queue: it holds what the dead process's queue held and counts only what this process asks. */
  fake: FakeFalQueue;
  /** POSTs the dead process made. */
  posted: number;
  dir: string;
  ids: { sessionId: string; runId: string; attemptId: string; requestId: string };
}

async function crashAt(point: string): Promise<Crashed> {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-fal-crash-"));
  dirs.push(dir);
  const run = await runIsolatedFixture(CHILD, { args: ["--import", "tsx", CHILD], timeoutMs: 60_000, env: { ...executionChildEnv(), CRASH_DIR: dir, CRASH_POINT: point } });
  assert.equal(run.timedOut, false, run.output);
  assert.equal(run.leaked, false);
  assert.equal(run.signal, "SIGKILL", `the child must die at "${point}": ${run.output}`);
  assert.equal(existsSync(join(dir, "completed-without-crash")), false);
  const state = JSON.parse(readFileSync(join(dir, "queue.json"), "utf8")) as { posts: number; requests: Array<{ id: string; endpoint: string; payload: Record<string, unknown> }> };
  const fake = await FakeFalQueue.start(await tinyPng());
  for (const request of state.requests) fake.requests.set(request.id, { ...request, submittedAtMs: Date.now(), polls: 0, stalledPolls: 0, removed: false, cancelCalls: 0, resultCalls: 0 });
  const fx = await engineFixture({ dir, context: { falPort: fake.port(), falPollDelayMs: 0 } });
  fixtures.push(fx);
  return { fx, fake, posted: state.posts, dir, ids: JSON.parse(readFileSync(join(dir, "ids.json"), "utf8")) };
}

const attempt = (c: Crashed) => c.fx.modules.ledger.getAttempt(c.fx.core.db, c.ids.attemptId)!;
const posts = (c: Crashed) => c.posted + c.fake.posts.length;

/** The restarted app: a new engine instance (with the lane's receipt peek, as the real one has) recovers what the dead process left. */
async function restart(c: Crashed): Promise<{ core: RunCore; report: Awaited<ReturnType<RunCore["recover"]>> }> {
  c.fx.modules.db.closeDb();
  const core = new c.fx.modules.core.RunCore({ peekProviderTask: peekProviderReceipt });
  setRunCoreForTests(core);
  const report = await core.recover();
  const again = await core.recover();
  assert.deepEqual(again.settled, [], "a second pass finds nothing left to settle");
  return { core, report };
}

/** What "look again" does for a parked attempt. */
async function lookUp(c: Crashed, core: RunCore): Promise<void> {
  assert.equal(core.beginLookup(c.ids.attemptId), true);
  await startFalLookup(c.fx.ctx, core, c.ids.requestId, c.ids.attemptId);
}

test("killed after the receipt was written, before the POST: unknown, and the restart sends nothing", async () => {
  const c = await crashAt("fal:receipt-reserved");
  assert.equal(c.posted, 0, "the child died before the request left");
  const { report } = await restart(c);
  assert.equal(attempt(c).status, "unknown");
  assert.equal(attempt(c).reasonCode, "ENGINE_RESTARTED_DURING_SUBMISSION");
  assert.deepEqual(report.resumable, []);
  assert.equal(posts(c), 0);
});

test("killed after the queue answered the POST, before the answer was written down: unknown, one POST, and the restart sends nothing", async () => {
  const c = await crashAt("fal:post-answered");
  assert.equal(c.posted, 1);
  await restart(c);
  assert.equal(attempt(c).status, "unknown");
  assert.equal(attempt(c).providerTaskId, null);
  assert.equal(createDbFalReceiptStore().read(c.ids.attemptId)?.requestId, undefined);
  assert.equal(posts(c), 1);
});

test("killed after the request id was written to the receipt, before the ledger heard of it: the receipt tells the restart, and a GET finishes the run", async () => {
  const c = await crashAt("fal:receipt-accepted");
  assert.equal(attempt(c).status, "submitting");
  assert.ok(createDbFalReceiptStore().read(c.ids.attemptId)?.requestId);
  const { core, report } = await restart(c);
  assert.deepEqual(report.resumable.map((entry) => entry.id), [c.ids.attemptId]);
  assert.equal(attempt(c).status, "accepted");
  assert.equal(attempt(c).stage, "resume-pending");
  await lookUp(c, core);
  assert.equal(attempt(c).status, "succeeded");
  assert.equal(sha256Hex(await readFile(join(c.dir, "generated", attempt(c).resultFilename!))), attempt(c).resultSha256);
  assert.equal(posts(c), 1, "the restart made no POST");
});

for (const point of ["status", "fal:file-downloaded"]) {
  test(`killed at ${point}: the accepted request is looked up with GETs and finished`, async () => {
    const c = await crashAt(point);
    assert.equal(attempt(c).status, "accepted");
    const { core, report } = await restart(c);
    assert.deepEqual(report.resumable.map((entry) => entry.id), [c.ids.attemptId]);
    await lookUp(c, core);
    assert.equal(attempt(c).status, "succeeded");
    assert.equal(posts(c), 1);
  });
}

test("killed after the bytes were kept: the restart publishes them from the recovery folder without asking the queue anything", async () => {
  const c = await crashAt("fal:file-kept");
  assert.ok(existsSync(join(c.dir, "recovery", c.ids.attemptId, "manifest.json")));
  const { report } = await restart(c);
  assert.equal(attempt(c).status, "succeeded");
  assert.deepEqual(report.resumable, []);
  assert.equal(sha256Hex(await readFile(join(c.dir, "generated", attempt(c).resultFilename!))), attempt(c).resultSha256);
  const asked = [...c.fake.requests.values()].reduce((n, request) => n + request.polls + request.resultCalls + request.cancelCalls, 0);
  assert.equal(asked, 0, "not a single request");
  assert.equal(posts(c), 1);
});
