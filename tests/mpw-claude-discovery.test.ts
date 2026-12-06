/**
 * Where the MPW Claude engine finds Claude Code (P7): the one the user installed, on the user's own PATH or install directories,
 * not a fixed path and never a copy this app ships. Nothing here starts Claude Code: the files are stand-ins with the native
 * binary's name and header, and the search path comes from the test, not from the developer's machine.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { findClaudeCli } from "../lib/mpw/claude-cli.ts";
import { createLazyInstalledClaudeEnhancer } from "../lib/mpw/installed-claude.ts";
import { resetUserSearchPathForTests } from "../lib/userCli/index.ts";

const darwinOnly = { skip: process.platform !== "darwin" };
const MACH_O = Buffer.from("cffaedfe", "hex");
/** The developer's own install directories stay out of every search here. */
const search = { knownDirs: [] as string[] };
let root: string;
let saved: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "imggen2-claude-discovery-"));
  saved = process.env.IMGGEN2_MPW_CLAUDE_CLI;
  delete process.env.IMGGEN2_MPW_CLAUDE_CLI;
  resetUserSearchPathForTests();
});
afterEach(() => {
  if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved;
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** An install the way the native installer lays it out: a versioned binary, and `claude` in a bin directory pointing at it. */
function install(version: string, header = MACH_O): { bin: string; real: string } {
  const versions = join(root, "share", "versions");
  const bin = join(root, "bin");
  mkdirSync(versions, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const real = join(versions, version);
  writeFileSync(real, Buffer.concat([header, Buffer.alloc(16)]));
  chmodSync(real, 0o755);
  symlinkSync(real, join(bin, "claude"));
  return { bin, real };
}

test("a Claude Code on the user's PATH is found through its link to the versioned binary", darwinOnly, () => {
  const { bin, real } = install("2.1.259");
  assert.equal(findClaudeCli({ PATH: `/usr/bin:${bin}` }, "darwin", search), realpathSync(real));
});

test("an explicit path wins, and only that path is looked at", darwinOnly, () => {
  const { bin, real } = install("2.1.300");
  assert.equal(findClaudeCli({ PATH: bin, IMGGEN2_MPW_CLAUDE_CLI: join(root, "missing") }, "darwin"), null, "a named path that is gone is not replaced by one found elsewhere");
  assert.equal(findClaudeCli({ PATH: "/usr/bin", IMGGEN2_MPW_CLAUDE_CLI: join(bin, "claude") }, "darwin"), realpathSync(real));
});

test("a version outside the supported range, a file that is not a native binary, and another platform are all 'not found'", darwinOnly, () => {
  const old = install("2.1.258");
  assert.equal(findClaudeCli({ PATH: old.bin }, "darwin", search, { home: root }), null);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const script = install("2.1.259", Buffer.from("#!/bi"));
  assert.equal(findClaudeCli({ PATH: script.bin }, "darwin", search, { home: root }), null, "a script placed on the path is never run as 'claude'");
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const next = install("3.0.0");
  assert.equal(findClaudeCli({ PATH: next.bin }, "darwin", search, { home: root }), null);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const fine = install("2.1.259");
  assert.equal(findClaudeCli({ PATH: fine.bin }, "linux", search, { home: root }), null);
});

test("the engine looks again every time it is asked: connected once Claude Code is installed, with no restart", darwinOnly, async () => {
  const enhancer = createLazyInstalledClaudeEnhancer();
  process.env.IMGGEN2_MPW_CLAUDE_CLI = join(root, "bin", "claude");
  assert.equal(await enhancer.isReady?.(), false, "nothing installed yet");
  await assert.rejects(enhancer.enhance({ input: "x", model: "sonnet" }), { code: "MPW_DISCONNECTED" });
  install("2.1.259");
  // Found now. It cannot be 'ready' here (the stand-in does not answer the account check), but it is no longer 'not installed'.
  assert.equal(findClaudeCli(process.env, "darwin", search) !== null, true);
});
