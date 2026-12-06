/**
 * Linux stage 3 (e): the MPW Claude engine finds the Linux native Claude Code. On the box the real file is `/home/box/bin/claude`
 * (755, the user's own), an ELF binary not named after its version, so the version comes from `claude --version`, asked only
 * after the location, permission, owner and ELF checks have passed. Nothing here runs a real CLI: the version reader is a stand-in.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { findClaudeCli, resetClaudeVersionCacheForTests } from "../lib/mpw/claude-cli.ts";
import { resetUserSearchPathForTests } from "../lib/userCli/index.ts";

const posixOnly = { skip: process.platform === "win32" };
const search = { knownDirs: [] as string[] };
/** e_ident: magic, ELFCLASS64, ELFDATA2LSB, version 1; e_type at offset 16 (2 = EXEC, 3 = DYN, 1 = REL). */
function elf({ cls = 2, data = 1, type = 3 } = {}): Buffer {
  const bytes = Buffer.alloc(64);
  Buffer.from("7f454c46", "hex").copy(bytes, 0);
  bytes[4] = cls; bytes[5] = data; bytes[6] = 1;
  bytes.writeUInt16LE(type, 16);
  return bytes;
}
let root: string;
let saved: string | undefined;
let asked: string[];
const reader = (answer: string | null) => (real: string) => { asked.push(real); return answer; };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-claude-linux-")));
  saved = process.env.IMGGEN2_MPW_CLAUDE_CLI;
  delete process.env.IMGGEN2_MPW_CLAUDE_CLI;
  asked = [];
  resetUserSearchPathForTests();
  resetClaudeVersionCacheForTests();
});
afterEach(() => {
  if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved;
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The box layout: a real file called `claude` in the user's bin. */
function boxInstall(content: Buffer = elf(), mode = 0o755): { bin: string; real: string } {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const real = join(bin, "claude");
  writeFileSync(real, content);
  chmodSync(real, mode);
  return { bin, real };
}

test("the box layout is found: an ELF named 'claude', its version asked once", posixOnly, () => {
  const { bin, real } = boxInstall();
  const deps = { readVersion: reader("2.1.300 (Claude Code)\n") };
  assert.equal(findClaudeCli({ PATH: `/nonexistent:${bin}` }, "linux", search, deps), real);
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, deps), real);
  assert.deepEqual(asked, [real], "an unchanged file is not asked again");
});

test("a changed file is asked again", posixOnly, () => {
  const { bin, real } = boxInstall();
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("2.1.300 (Claude Code)") }), real);
  writeFileSync(real, Buffer.concat([elf(), Buffer.alloc(8)]));
  utimesSync(real, new Date(), new Date(Date.now() + 5000));
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("2.0.1 (Claude Code)") }), null, "the new file is too old");
  assert.equal(asked.length, 2);
});

test("the native installer layout uses the version in the file name and runs nothing", posixOnly, () => {
  const versions = join(root, "share", "claude", "versions");
  const bin = join(root, "local-bin");
  mkdirSync(versions, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const real = join(versions, "2.1.259");
  writeFileSync(real, elf({ type: 2 }));
  chmodSync(real, 0o755);
  symlinkSync(real, join(bin, "claude"));
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("9.9.9 (Claude Code)") }), real);
  assert.deepEqual(asked, []);
  writeFileSync(real, elf());
  const old = join(versions, "2.1.258");
  writeFileSync(old, elf());
  chmodSync(old, 0o755);
  rmSync(join(bin, "claude"));
  symlinkSync(old, join(bin, "claude"));
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("2.1.300 (Claude Code)") }), null, "a named version outside the range is not overridden by asking");
});

test("a version outside the range, or no readable answer, is 'not found'", posixOnly, () => {
  const { bin } = boxInstall();
  for (const answer of ["2.1.258 (Claude Code)", "3.0.0 (Claude Code)", "Claude Code", "", null]) {
    resetClaudeVersionCacheForTests();
    assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader(answer) }), null, String(answer));
  }
});

test("a version number from another program is not taken as Claude Code", posixOnly, () => {
  const { bin } = boxInstall();
  for (const answer of ["2.1.300", "other-tool 2.1.300\n"]) {
    resetClaudeVersionCacheForTests();
    assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader(answer) }), null, answer);
  }
});

test("no answer is retried after a short wait, a real answer is kept", posixOnly, () => {
  const { bin, real } = boxInstall();
  let clock = 1_000;
  const now = () => clock;
  let answer: string | null = null;
  const deps = { now, readVersion: (path: string) => { asked.push(path); return answer; } };
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, deps), null, "a timed-out first call");
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, deps), null, "not asked again at once");
  assert.equal(asked.length, 1);
  answer = "2.1.300 (Claude Code)";
  clock += 60_001;
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, deps), real, "asked again after the wait");
  clock += 10 * 60_000;
  answer = null;
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, deps), real);
  assert.equal(asked.length, 2, "an answer is not asked again");
});

test("anything that is not a 64-bit ELF executable is refused before it is ever run", posixOnly, () => {
  const cases: [string, Buffer][] = [
    ["a script", Buffer.from("#!/bin/sh\necho 2.1.300\n")],
    ["a Mach-O binary", Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.alloc(60)])],
    ["a 32-bit ELF", elf({ cls: 1 })],
    ["a big-endian ELF", elf({ data: 2 })],
    ["a relocatable object", elf({ type: 1 })],
    ["a file shorter than an ELF header", Buffer.from("7f454c46", "hex")],
  ];
  for (const [name, content] of cases) {
    rmSync(join(root, "bin"), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    const { bin } = boxInstall(content);
    assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("2.1.300 (Claude Code)") }), null, name);
  }
  assert.deepEqual(asked, []);
});

test("the location rules still apply: group-writable, another owner, no execute bit", posixOnly, () => {
  let { bin } = boxInstall(elf(), 0o775);
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("2.1.300 (Claude Code)") }), null, "group-writable");
  rmSync(join(root, "bin"), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  ({ bin } = boxInstall(elf(), 0o644));
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("2.1.300 (Claude Code)") }), null, "no execute bit");
  rmSync(join(root, "bin"), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  ({ bin } = boxInstall());
  const someoneElse = (process.getuid?.() ?? 1000) + 4242;
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { readVersion: reader("2.1.300 (Claude Code)"), locate: { uid: someoneElse } }), null, "owned by another user");
  assert.deepEqual(asked, [], "none of them was run");
});

test("an explicit path is honoured on Linux too, and only that path", posixOnly, () => {
  const { bin, real } = boxInstall();
  const deps = { readVersion: reader("2.1.300 (Claude Code)") };
  assert.equal(findClaudeCli({ PATH: "/usr/bin", IMGGEN2_MPW_CLAUDE_CLI: real }, "linux", search, deps), real);
  assert.equal(findClaudeCli({ PATH: bin, IMGGEN2_MPW_CLAUDE_CLI: join(root, "missing", "claude") }, "linux", search, deps), null);
});

test("other platforms stay unsupported", posixOnly, () => {
  const { bin } = boxInstall();
  for (const platform of ["win32", "freebsd"] as const) assert.equal(findClaudeCli({ PATH: bin }, platform, search, { readVersion: reader("2.1.300 (Claude Code)") }), null);
  assert.equal(findClaudeCli({ PATH: bin }, "darwin", search, { home: root, readVersion: reader("2.1.300 (Claude Code)") }), null, "macOS keeps its own rule: an ELF is not its native build");
  assert.deepEqual(asked, []);
});

/**
 * The box as measured: the first `claude` on PATH is a bash wrapper that starts the newest build under
 * ~/.local/share/claude/versions. With no native build on the search path, the installer's store is used, under the same rules.
 */
const WRAPPER = Buffer.from("#!/bin/bash\nexec \"$HOME/.local/share/claude/versions/2.1.319\" \"$@\"\n");

function store(home: string, builds: Record<string, { content?: Buffer; mode?: number }>): string {
  const dir = join(home, ".local", "share", "claude", "versions");
  mkdirSync(dir, { recursive: true });
  for (const [name, { content = elf(), mode = 0o755 }] of Object.entries(builds)) {
    writeFileSync(join(dir, name), content);
    chmodSync(join(dir, name), mode);
  }
  return dir;
}

test("a wrapper script on PATH: the newest supported build in the installer's store is used, and nothing is run", posixOnly, () => {
  const home = join(root, "home");
  const { bin } = boxInstall(WRAPPER);
  const dir = store(home, { "2.1.300": {}, "2.1.319": {}, "2.1.320.tmp": {}, "3.0.0": {}, "2.1.258": {} });
  const deps = { home, readVersion: reader("2.1.300 (Claude Code)") };
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, deps), join(dir, "2.1.319"));
  assert.equal(findClaudeCli({ PATH: "/nonexistent" }, "linux", search, deps), join(dir, "2.1.319"), "no claude on PATH at all");
  assert.deepEqual(asked, []);
});

test("only builds outside the supported range, or no store at all, is 'not found'", posixOnly, () => {
  const home = join(root, "home");
  const { bin } = boxInstall(WRAPPER);
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home }), null, "no store");
  store(home, { "2.1.258": {}, "3.0.0": {}, "3.1.0": {} });
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home }), null);
});

test("a store build that fails a check is skipped for the next older one", posixOnly, () => {
  const home = join(root, "home");
  const { bin } = boxInstall(WRAPPER);
  const dir = store(home, {
    "2.1.330": { mode: 0o775 },
    "2.1.329": { mode: 0o644 },
    "2.1.328": { content: Buffer.from("#!/bin/sh\n") },
    "2.1.327": { content: elf({ type: 1 }) },
    "2.1.300": {},
  });
  writeFileSync(join(root, "elsewhere"), elf());
  chmodSync(join(root, "elsewhere"), 0o755);
  symlinkSync(join(root, "elsewhere"), join(dir, "2.1.331"));
  mkdirSync(join(dir, "2.1.332"));
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home }), join(dir, "2.1.300"));
  rmSync(join(dir, "2.1.300"), { force: true, maxRetries: 5, retryDelay: 100 });
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home }), null, "nothing safe is left");
});

test("a store owned by another user, or in the app's own tree, is refused", posixOnly, () => {
  const home = join(root, "home");
  const { bin } = boxInstall(WRAPPER);
  store(home, { "2.1.319": {} });
  const someoneElse = (process.getuid?.() ?? 1000) + 4242;
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home, locate: { uid: someoneElse } }), null, "owned by another user");
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home, locate: { appRoots: [home] } }), null, "inside the app's tree");
});

test("an explicit path is never replaced by the store", posixOnly, () => {
  const home = join(root, "home");
  const { real } = boxInstall(WRAPPER);
  store(home, { "2.1.319": {} });
  assert.equal(findClaudeCli({ PATH: "/nonexistent", IMGGEN2_MPW_CLAUDE_CLI: real }, "linux", search, { home }), null, "a named wrapper");
  assert.equal(findClaudeCli({ PATH: "/nonexistent", IMGGEN2_MPW_CLAUDE_CLI: join(root, "missing", "claude") }, "linux", search, { home }), null, "a named path that is gone");
});

test("a native build on PATH is used as before, even when the store holds a newer one", posixOnly, () => {
  const home = join(root, "home");
  const { bin, real } = boxInstall();
  store(home, { "2.1.319": {} });
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home, readVersion: reader("2.1.300 (Claude Code)") }), real);
  resetClaudeVersionCacheForTests();
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home, readVersion: reader("2.1.258 (Claude Code)") }), null, "an old native build is an install to update, not replaced");
});

test("macOS uses the same store, with its own native check", posixOnly, () => {
  const home = join(root, "home");
  const { bin } = boxInstall(WRAPPER);
  const machO = Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.alloc(60)]);
  const dir = store(home, { "2.1.319": { content: elf() }, "2.1.300": { content: machO } });
  assert.equal(findClaudeCli({ PATH: bin }, "darwin", search, { home }), join(dir, "2.1.300"), "an ELF is not the macOS build");
  assert.equal(findClaudeCli({ PATH: bin }, "linux", search, { home }), join(dir, "2.1.319"), "a Mach-O is not the Linux build");
});
