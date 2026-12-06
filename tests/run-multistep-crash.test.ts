import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { executionChildEnv, runIsolatedFixture } from "./_executionTestProcess.ts";

/**
 * Forced termination in the middle of an upstream run. The app is a real child process that SIGKILLs itself at the
 * named point (tests/_multiCrashChild.ts); this process then plays the restarted app: a new engine instance on the
 * same database recovers the run. Whatever the point: no provider call after the crash, nothing submitted twice, the
 * results that were already stored untouched, and no step left looking busy.
 */

const CHILD = fileURLToPath(new URL("./_multiCrashChild.ts", import.meta.url));
const dirs: string[] = [];
const fixtures: EngineFixture[] = [];
const nativeFetch = globalThis.fetch;
after(async () => {
  globalThis.fetch = nativeFetch;
  for (const fx of fixtures) await fx.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function crashAt(point: string) {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-multicrash-"));
  dirs.push(dir);
  const run = await runIsolatedFixture(CHILD, { args: ["--import", "tsx", CHILD], timeoutMs: 60_000, env: { ...executionChildEnv(), CRASH_DIR: dir, CRASH_POINT: point } });
  assert.equal(run.timedOut, false, run.output);
  assert.equal(run.leaked, false);
  assert.equal(run.signal, "SIGKILL", `the child must die at "${point}": ${run.output}`);
  assert.equal(existsSync(join(dir, "completed-without-crash")), false);
  const fx = await engineFixture({ dir });
  fixtures.push(fx);
  const ids = JSON.parse(readFileSync(join(dir, "ids.json"), "utf8")) as { sessionId: string; runId: string; attempts: Record<string, string> };
  const calls = () => (existsSync(join(dir, "provider-calls.log")) ? readFileSync(join(dir, "provider-calls.log"), "utf8").split("\n").filter(Boolean) : []);
  return { fx, dir, ids, calls };
}

type Crashed = Awaited<ReturnType<typeof crashAt>>;
const status = (c: Crashed, node: string) => c.fx.modules.ledger.getAttempt(c.fx.core.db, c.ids.attempts[node]!)!;

async function restartAndRecover(c: Crashed) {
  globalThis.fetch = (() => { throw new Error("the restarted app must not call any provider"); }) as typeof fetch;
  const restarted = c.fx.restart();
  const report = await restarted.recover();
  assert.deepEqual((await restarted.recover()).settled, [], "a second pass finds nothing left to settle");
  return { report, restarted };
}

test("killed after the plan was stored and before anything was sent: every step fails as not sent", async () => {
  const c = await crashAt("committed");
  assert.deepEqual(["a", "b", "c"].map((node) => status(c, node).status), ["planned", "planned", "planned"]);
  await restartAndRecover(c);
  assert.deepEqual(["a", "b", "c"].map((node) => status(c, node).status), ["failed", "failed", "failed"]);
  assert.ok(["a", "b", "c"].every((node) => status(c, node).reasonCode === "ENGINE_INTERRUPTED_BEFORE_SUBMIT"));
  assert.equal(c.fx.modules.ledger.getRun(c.fx.core.db, c.ids.runId)!.status, "failed");
  assert.deepEqual(c.calls(), []);
});

test("killed right after the first step was committed as 'submitting': it is unknown, the rest were never sent", async () => {
  const c = await crashAt("submitting-a");
  assert.equal(status(c, "a").status, "submitting", "committed before anything could leave the process");
  await restartAndRecover(c);
  assert.deepEqual(["a", "b", "c"].map((node) => status(c, node).status), ["unknown", "failed", "failed"]);
  assert.equal(status(c, "a").reasonCode, "ENGINE_RESTARTED_DURING_SUBMISSION");
  assert.equal(c.fx.modules.ledger.getRun(c.fx.core.db, c.ids.runId)!.status, "unknown");
  assert.deepEqual(c.calls(), []);
});

test("killed after the first result was stored and before the second step was sent: a keeps its result, the others are not sent", async () => {
  const c = await crashAt("after-a-result");
  const result = JSON.parse(await readFile(join(c.dir, "a-result.json"), "utf8")) as { filename: string; sha256: string };
  assert.equal(status(c, "a").status, "succeeded");
  const { restarted } = await restartAndRecover(c);
  assert.deepEqual(["a", "b", "c"].map((node) => c.fx.modules.ledger.getAttempt(restarted.db, c.ids.attempts[node]!)!.status), ["succeeded", "failed", "failed"]);
  assert.equal(status(c, "b").reasonCode, "ENGINE_INTERRUPTED_BEFORE_SUBMIT");
  assert.equal(createHash("sha256").update(await readFile(join(c.dir, "generated", result.filename))).digest("hex"), result.sha256, "the stored result is byte-identical");
  assert.deepEqual(c.calls(), ["a"], "recovery sent nothing");
  assert.equal(c.fx.modules.ledger.getRun(restarted.db, c.ids.runId)!.status, "failed");
});

test("killed while the second step was out: a keeps its result, b is unknown (the one call is the only one), c is not sent", async () => {
  const c = await crashAt("provider-sent-b");
  assert.deepEqual(c.calls(), ["a", "b"]);
  await restartAndRecover(c);
  assert.deepEqual(["a", "b", "c"].map((node) => status(c, node).status), ["succeeded", "unknown", "failed"]);
  assert.equal(status(c, "b").reasonCode, "ENGINE_RESTARTED_DURING_SUBMISSION");
  assert.equal(c.fx.modules.ledger.getRun(c.fx.core.db, c.ids.runId)!.status, "unknown");
  assert.deepEqual(c.calls(), ["a", "b"], "neither recovery nor reopening called a provider");
  // The node b is held: a plain new run is refused until the user decides.
  const hold = c.fx.modules.ledger.findNodeHold(c.fx.core.db, c.ids.sessionId, "b");
  assert.equal(hold?.kind, "uncertain");
  assert.equal(c.fx.modules.ledger.findNodeHold(c.fx.core.db, c.ids.sessionId, "c"), null, "c was never sent and holds nothing");
  assert.equal(c.fx.modules.ledger.findNodeHold(c.fx.core.db, c.ids.sessionId, "a"), null);
});
