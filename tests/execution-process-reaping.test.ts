import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { executionChildEnv, runIsolatedFixture } from "./_executionTestProcess.ts";

/**
 * `node --test file` runs the file as a grandchild. Before the process-group kill, a fixture
 * that hung (or finished leaving a descendant) was SIGKILLed at the direct child only and the
 * grandchild stayed behind with parent pid 1. These tests pin the contract of the helper.
 */
const GRANDCHILD = `
import { spawn } from "node:child_process";
const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
sleeper.unref();
console.log("GRANDCHILD_PID=" + sleeper.pid);
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function grandchildPid(output: string): number {
  const match = /GRANDCHILD_PID=(\d+)/.exec(output);
  assert.ok(match, `fixture did not report a grandchild: ${output}`);
  return Number(match[1]);
}

async function withScript<T>(body: string, run: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-reaping-"));
  try {
    const file = join(dir, "fixture.mjs");
    await writeFile(file, body);
    return await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const plain = (file: string) => ({ env: executionChildEnv(), args: [file] });

test("a fixture that exits cleanly leaves nothing behind", () =>
  withScript('console.log("done");', async (file) => {
    const result = await runIsolatedFixture(file, plain(file));
    assert.equal(result.code, 0);
    assert.equal(result.leaked, false);
    assert.equal(result.timedOut, false);
  }));

test("a descendant that outlives the fixture is reported as a leak and killed", () =>
  withScript(GRANDCHILD, async (file) => {
    const result = await runIsolatedFixture(file, plain(file));
    assert.equal(result.code, 0);
    assert.equal(result.leaked, true, "the sleeper outlived its parent");
    const pid = grandchildPid(result.output);
    assert.equal(alive(pid), false, "the leaked descendant was killed with the group");
  }));

test("a hung fixture is killed together with its descendants when it times out", () =>
  withScript(`${GRANDCHILD}\nsetInterval(() => {}, 1000);`, async (file) => {
    const result = await runIsolatedFixture(file, { ...plain(file), timeoutMs: 1_500 });
    assert.equal(result.timedOut, true);
    const pid = grandchildPid(result.output);
    assert.equal(alive(pid), false, "no orphan is left after the timeout kill");
  }));
