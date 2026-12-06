import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { executionChildEnv, runIsolatedFixture } from "./_executionTestProcess.ts";

/**
 * The classic routes through a forced termination (P4c). The first child is the app SIGKILLed at a point of one request;
 * the second is the app started again on the same home, played as a user would: the same request, the same wish as a new
 * request, the wish naming the attempt in doubt. The provider log is shared: it is how every call is counted.
 */

const CHILD = fileURLToPath(new URL("./_classicCrashChild.ts", import.meta.url));
const dirs: string[] = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

async function child(dir: string, env: Record<string, string>) {
  const run = await runIsolatedFixture(CHILD, { args: ["--import", "tsx", CHILD], timeoutMs: 90_000, env: { ...executionChildEnv(), CRASH_DIR: dir, ...env } });
  assert.equal(run.timedOut, false, run.output);
  assert.equal(run.leaked, false, "no process outlives the child");
  return run;
}
const calls = (dir: string) => (existsSync(join(dir, "provider-calls.log")) ? readFileSync(join(dir, "provider-calls.log"), "utf8").split("\n").filter(Boolean).length : 0);

for (const surface of ["generate", "edit", "multimode"] as const) {
  describe(`${surface}: killed after the provider received the request`, () => {
    test("restart: the request is unknown, the same wish is refused without a call, and only naming the attempt sends one more", async () => {
      const dir = mkdtempSync(join(tmpdir(), "imggen2-classic-crash-"));
      dirs.push(dir);
      const crashed = await child(dir, { CRASH_MODE: "crash", CRASH_SURFACE: surface, CRASH_POINT: "provider-sent" });
      assert.equal(crashed.signal, "SIGKILL", `the child must die at the provider: ${crashed.output}`);
      assert.equal(existsSync(join(dir, "completed-without-crash")), false);
      assert.equal(calls(dir), 1);
      const restarted = await child(dir, { CRASH_MODE: "restart", CRASH_SURFACE: surface });
      assert.equal(restarted.code, 0, restarted.output);
      const report = JSON.parse(readFileSync(join(dir, "restart-report.json"), "utf8"));
      // The same request is the same request: answered from the ledger, as in doubt.
      assert.equal(report.same.body.deduplicated, true, JSON.stringify(report.same));
      assert.equal(report.same.body.state, "unknown");
      // It is on the list of requests that need checking, with its intent.
      assert.equal(report.holds.holds.length, 1);
      assert.match(report.holds.holds[0].intentKey, /^gi-/);
      // The same wish as a new request is refused, and nothing was sent for it.
      assert.equal(report.fresh.status, 409);
      assert.equal(report.fresh.body.code, "RUN_STEP_UNCERTAIN");
      assert.equal(calls(dir), 2, "exactly one call more than the crashed one: the one that named the attempt");
      // Naming the attempt is accepted, and its success releases the hold.
      assert.ok(report.anew.status === 200 || report.anew.status === 202, JSON.stringify(report.anew));
      assert.equal(report.holdsAfter.holds.length, 0);
      assert.equal((await readdir(join(dir, "generated"))).filter((name) => name.endsWith(".png")).length, 1);
    });
  });
}

describe("generate: killed with the result in the commit", () => {
  test("restart: the staged result is published without the provider, and the same request answers with it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "imggen2-classic-crash-"));
    dirs.push(dir);
    const crashed = await child(dir, { CRASH_MODE: "crash", CRASH_SURFACE: "generate", CRASH_POINT: "commit-intent-recorded" });
    assert.equal(crashed.signal, "SIGKILL", crashed.output);
    assert.equal(calls(dir), 1);
    assert.equal(existsSync(join(dir, "recovery")), true, "the received bytes were kept before anything was staged");
    const restarted = await child(dir, { CRASH_MODE: "restart", CRASH_SURFACE: "generate" });
    assert.equal(restarted.code, 0, restarted.output);
    const report = JSON.parse(readFileSync(join(dir, "restart-report.json"), "utf8"));
    assert.equal(report.same.body.deduplicated, true);
    assert.equal(report.same.body.state, "succeeded");
    assert.deepEqual(report.holds.holds, [], "a recovered result holds nothing");
    assert.equal(calls(dir), 1, "the restarted app made no provider call at all");
    const files = (await readdir(join(dir, "generated"))).filter((name) => name.endsWith(".png"));
    assert.equal(files.length, 1);
  });
});
