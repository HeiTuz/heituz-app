import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isolationEnv } from "./_isolatedEnv.ts";
import { DETACHED_GROUP, killGroup, waitGroupGone } from "./_processGroup.ts";

/**
 * No credentials, config roots, or ambient Node loader flags cross this boundary. The
 * parent's isolation does: its HOME (so `os.homedir()` is never the real home) and the
 * external-network-block preload (tests/_isolatedEnv.ts).
 */
export function executionChildEnv(parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "TZ"]) {
    if (parent[key] !== undefined) env[key] = parent[key];
  }
  return { ...env, ...isolationEnv(parent) };
}

export interface FixtureRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  output: string;
  /** The child (or a descendant) outlived the run and had to be killed. */
  leaked: boolean;
  timedOut: boolean;
}

/**
 * Runs `node --test <file>` as an isolated fixture in its own process group. The group is
 * what gets killed on timeout and what is checked afterwards: `node --test` spawns the test
 * file as a grandchild, so killing only the direct child leaves that grandchild running as
 * an orphan (a leak that used to appear once per run of a hanging fixture).
 */
export async function runIsolatedFixture(
  file: string, options: { timeoutMs?: number; env?: NodeJS.ProcessEnv; args?: string[] } = {},
): Promise<FixtureRun> {
  const { timeoutMs = 60_000, env = { ...executionChildEnv(), EXECUTION_TEST_FILE: pathToFileURL(file).href } } = options;
  const args = options.args ?? ["--experimental-test-module-mocks", "--import", "tsx", "--test", file];
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: DETACHED_GROUP });
  const pgid = child.pid!;
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killGroup(pgid); }, timeoutMs);
  try {
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    const leaked = !timedOut && !(await waitGroupGone(pgid, 3_000));
    return { ...exit, output, leaked, timedOut };
  } finally {
    clearTimeout(timer);
    // Whatever happened above, nothing of this fixture may keep running.
    killGroup(pgid);
    await waitGroupGone(pgid);
  }
}

export function executionTestProcess(url: string): boolean {
  if (process.env.EXECUTION_TEST_FILE === url && process.execArgv.includes("--experimental-test-module-mocks")) {
    if (process.platform === "win32") delete process.env.USERPROFILE;
    return true;
  }
  test(`isolated execution fixture: ${fileURLToPath(url)}`, { timeout: 65_000 }, async (t) => {
    const result = await runIsolatedFixture(fileURLToPath(url));
    t.diagnostic(result.output);
    assert.equal(result.timedOut, false, `fixture timed out and its process group was killed: ${result.output}`);
    assert.equal(result.signal, null, `fixture killed: ${result.output}`);
    assert.equal(result.code, 0, result.output);
    assert.equal(result.leaked, false, "fixture left a process behind after exiting");
  });
  return false;
}
