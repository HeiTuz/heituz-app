/**
 * The settings screen's Claude Code status judges the same file the MPW Claude engine runs (lib/userCli/claudeStore.ts). Three
 * cases used to disagree, each "not usable" on the settings screen and "connected" in the engine: a wrapper script on PATH
 * that starts a newer build than the supported range, a `claude` on PATH that locateCli refuses, and no `claude` on the search
 * path at all while the installer's store holds builds. The probe runner is a stand-in and no real CLI starts.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { findClaudeCli, resetClaudeVersionCacheForTests } from "../lib/mpw/claude-cli.ts";
import { detectUserCli, resetUserSearchPathForTests, type DetectDeps, type ProbeRunner, type UserCliStatus } from "../lib/userCli/index.ts";

const posixOnly = { skip: process.platform === "win32" };
/** The checks run as Linux; the file system is the host's, which is all they need. */
const platform = "linux" as const;
const WRAPPER = Buffer.from("#!/bin/bash\nexec \"$HOME/.local/share/claude/versions/3.0.0\" \"$@\"\n");
const SIGNED_IN = '{"loggedIn":true,"authMethod":"claude.ai"}';

/** A 64-bit little-endian Mach-O header (the macOS native build). */
function macho(): Buffer {
  const bytes = Buffer.alloc(64);
  Buffer.from("cffaedfe", "hex").copy(bytes, 0);
  return bytes;
}

function elf(): Buffer {
  const bytes = Buffer.alloc(64);
  Buffer.from("7f454c46", "hex").copy(bytes, 0);
  bytes[4] = 2; bytes[5] = 1; bytes[6] = 1;
  bytes.writeUInt16LE(3, 16);
  return bytes;
}

let root: string;
let bin: string;
let home: string;
let ran: Array<{ file: string; args: readonly string[] }>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-claude-store-")));
  bin = join(root, "bin");
  home = join(root, "home");
  mkdirSync(bin);
  ran = [];
  resetUserSearchPathForTests();
  resetClaudeVersionCacheForTests();
});
afterEach(() => { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

function put(path: string, content: Buffer, mode = 0o755): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

/** A store under `home`; each entry is a build named after its version. */
function store(builds: Record<string, { content?: Buffer; mode?: number }>): string {
  const dir = join(home, ".local", "share", "claude", "versions");
  for (const [name, { content = elf(), mode = 0o755 }] of Object.entries(builds)) put(join(dir, name), content, mode);
  return dir;
}

/** What the CLI at each path says for `--version` (its real file's name, a wrapper stands for a build of 3.0.0) and for `auth status --json`. */
function runner(auth = SIGNED_IN): ProbeRunner {
  return async (file, args) => {
    ran.push({ file, args });
    const name = realpathSync(file).split("/").pop()!;
    if (args[0] === "--version") return { code: 0, stdout: /^\d/.test(name) ? `${name} (Claude Code)\n` : "3.0.0 (Claude Code)\n", stderr: "", timedOut: false };
    return { code: 0, stdout: auth, stderr: "", timedOut: false };
  };
}

const detect = (extra: Partial<DetectDeps> = {}, auth?: string): Promise<UserCliStatus> =>
  detectUserCli("claude", { dirs: [bin], run: runner(auth), home, locate: { platform }, ...extra });
const engine = (env: NodeJS.ProcessEnv = { PATH: bin }) => findClaudeCli(env, platform, { knownDirs: [] }, { home });
const probed = () => [...new Set(ran.map((call) => call.file))];

test("a wrapper on PATH that starts a build above the supported range: the store's supported build is probed, as the engine picks it", posixOnly, async () => {
  const wrapper = put(join(bin, "claude"), WRAPPER);
  const dir = store({ "2.1.300": {}, "2.1.319": {}, "3.0.0": {} });
  const status = await detect();
  assert.deepEqual(status, { cli: "claude", state: "ready", path: join(dir, "2.1.319"), version: "2.1.319", minVersion: "2.1.259" });
  assert.equal(engine(), status.path, "the same file the engine runs");
  assert.deepEqual(probed(), [join(dir, "2.1.319")], "the wrapper is not started");
  assert.ok(!probed().includes(wrapper));
});

test("a `claude` on PATH that locateCli refuses: the store's build is probed instead of 'not executable'", posixOnly, async () => {
  const dir = store({ "2.1.319": {} });
  for (const [what, content, mode] of [["group-writable wrapper", WRAPPER, 0o775], ["group-writable native build", elf(), 0o775], ["no execute bit", elf(), 0o644]] as const) {
    rmSync(join(bin, "claude"), { force: true, maxRetries: 5, retryDelay: 100 });
    put(join(bin, "claude"), content, mode);
    const status = await detect();
    assert.deepEqual([status.state, status.path, status.version], ["ready", join(dir, "2.1.319"), "2.1.319"], what);
    assert.equal(engine(), status.path, what);
  }
  assert.deepEqual(probed(), [join(dir, "2.1.319")]);
});

test("nothing named `claude` on the search path but a store: the store's build, not 'not installed'", posixOnly, async () => {
  assert.equal((await detect()).state, "not_installed", "no store yet");
  assert.equal(engine(), null);
  const dir = store({ "2.1.300": {}, "2.1.320.tmp": {} });
  const status = await detect();
  assert.deepEqual([status.state, status.path, status.version], ["ready", join(dir, "2.1.300"), "2.1.300"]);
  assert.equal(engine(), status.path);
});

test("the build the status probes is the one whose login check is asked", posixOnly, async () => {
  const dir = store({ "2.1.319": {} });
  const loggedOut = await detect({}, '{"loggedIn":false}');
  assert.deepEqual([loggedOut.state, loggedOut.path], ["not_logged_in", join(dir, "2.1.319")]);
  assert.deepEqual(ran.map((call) => [call.file, call.args[0]]), [[join(dir, "2.1.319"), "--version"], [join(dir, "2.1.319"), "auth"]]);
});

test("a store with nothing usable leaves the search path's verdict as it was", posixOnly, async () => {
  store({ "2.1.258": {}, "3.0.0": {}, "2.1.319": { mode: 0o775 }, "2.1.318": { content: WRAPPER }, "2.1.317": { mode: 0o644 } });
  assert.equal((await detect()).state, "not_installed");
  put(join(bin, "claude"), WRAPPER, 0o775);
  const refused = await detect();
  assert.deepEqual([refused.state, refused.reason], ["not_executable", "unsafe_location"]);
  assert.equal(engine(), null);
  rmSync(join(bin, "claude"), { force: true, maxRetries: 5, retryDelay: 100 });
  put(join(bin, "claude"), WRAPPER);
  const wrapped = await detect();
  assert.deepEqual([wrapped.state, wrapped.path, wrapped.version], ["unsupported_version", join(bin, "claude"), "3.0.0"], "a wrapper with no usable build behind it is probed as before");
});

test("a store owned by another user or inside the app's own tree is not used by the status either", posixOnly, async () => {
  store({ "2.1.319": {} });
  const someoneElse = (process.getuid?.() ?? 1000) + 4242;
  assert.equal((await detect({ locate: { platform, uid: someoneElse } })).state, "not_installed");
  assert.equal((await detect({ locate: { platform, appRoots: [home] } })).state, "not_installed");
});

test("a native build on PATH is probed where it is, even when the store holds another; one above the range is not replaced", posixOnly, async () => {
  const dir = store({ "2.1.319": {} });
  const real = put(join(root, "elsewhere", "2.1.300"), elf());
  symlinkSync(real, join(bin, "claude"));
  const status = await detect();
  assert.deepEqual([status.state, status.path, status.version], ["ready", join(bin, "claude"), "2.1.300"]);
  assert.ok(!probed().includes(join(dir, "2.1.319")));
  rmSync(join(bin, "claude"), { force: true, maxRetries: 5, retryDelay: 100 });
  const newer = put(join(root, "elsewhere", "3.0.1"), elf());
  symlinkSync(newer, join(bin, "claude"));
  const above = await detect();
  assert.deepEqual([above.state, above.path, above.reason], ["unsupported_version", join(bin, "claude"), "newer_than_checked"]);
  assert.equal(engine(), null, "the engine does not replace it either");
});

test("a path named outright is never replaced by the store", posixOnly, async () => {
  store({ "2.1.319": {} });
  const named = put(join(root, "named", "claude"), WRAPPER);
  const status = await detect({ explicitPath: named });
  assert.deepEqual([status.state, status.path, status.version], ["unsupported_version", named, "3.0.0"]);
  const missing = await detect({ explicitPath: join(root, "named", "gone") });
  assert.equal(missing.state, "not_installed");
});

/** A login shell that answers with these directories as its PATH, and counts how often it was asked (no shell starts). */
function loginShell(dirs: readonly string[]) {
  const asked = { count: 0 };
  const runShell = async () => { asked.count += 1; return `noise__IMGGEN2_PATH_START__${dirs.join(":")}__IMGGEN2_PATH_END__`; };
  return { asked, search: { env: { PATH: bin }, knownDirs: [] as string[], home, shell: "/bin/sh", runShell } };
}

test("without injected directories: the store is looked at after the quick search and before the login shell, which is asked only when the store has nothing", posixOnly, async () => {
  const shellBin = join(root, "shell-bin");
  symlinkSync(put(join(root, "elsewhere", "2.1.300"), elf()), (mkdirSync(shellBin), join(shellBin, "claude")));
  const dir = store({ "2.1.319": {} });
  const withStore = loginShell([shellBin]);
  const stored = await detectUserCli("claude", { run: runner(), home, locate: { platform }, search: withStore.search });
  assert.deepEqual([stored.state, stored.path, stored.version], ["ready", join(dir, "2.1.319"), "2.1.319"], "the store's build, not the login shell's");
  assert.equal(withStore.asked.count, 0, "the login shell is not asked while the store has a build");
  assert.equal(engine(), stored.path, "the engine picks the same file");

  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  resetUserSearchPathForTests();
  const empty = loginShell([shellBin]);
  const viaShell = await detectUserCli("claude", { run: runner(), home, locate: { platform }, search: empty.search });
  assert.deepEqual([viaShell.state, viaShell.path, viaShell.version], ["ready", join(shellBin, "claude"), "2.1.300"], "an empty store leaves the login shell's PATH to find it");
  assert.equal(empty.asked.count, 1);
  assert.equal(engine(), realpathSync(viaShell.path!), "the engine, once the login shell's PATH is known, runs that file");
});

test("macOS: a wrapper on PATH is replaced by the store's Mach-O build, a Linux ELF in the store is not a build there, a Mach-O on PATH stands", posixOnly, async () => {
  const mac = "darwin" as const;
  const darwinEngine = () => findClaudeCli({ PATH: bin }, mac, { knownDirs: [] }, { home });
  put(join(bin, "claude"), WRAPPER);
  const dir = store({ "2.1.319": { content: macho() }, "2.1.320": { content: elf() } });
  const status = await detect({ locate: { platform: mac } });
  assert.deepEqual([status.state, status.path, status.version], ["ready", join(dir, "2.1.319"), "2.1.319"], "the newest build that is a Mach-O");
  assert.equal(darwinEngine(), status.path);
  assert.ok(!probed().includes(join(bin, "claude")), "the wrapper is not started");

  rmSync(join(bin, "claude"), { force: true, maxRetries: 5, retryDelay: 100 });
  const native = put(join(root, "elsewhere", "2.1.300"), macho());
  symlinkSync(native, join(bin, "claude"));
  const onPath = await detect({ locate: { platform: mac } });
  assert.deepEqual([onPath.state, onPath.path, onPath.version], ["ready", join(bin, "claude"), "2.1.300"], "a Mach-O on PATH is probed where it is");
  assert.equal(darwinEngine(), native);

  rmSync(join(dir, "2.1.319"), { force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(join(bin, "claude"), { force: true, maxRetries: 5, retryDelay: 100 });
  put(join(bin, "claude"), WRAPPER);
  const noMacho = await detect({ locate: { platform: mac } });
  assert.deepEqual([noMacho.state, noMacho.path], ["unsupported_version", join(bin, "claude")], "only an ELF in the store: the wrapper's old verdict stands");
  assert.equal(darwinEngine(), null);
});

test("Codex is judged as before: a script on PATH is probed where it is and an empty search is 'not installed', store or not", posixOnly, async () => {
  store({ "2.1.319": {} });
  const run: ProbeRunner = async (file, args) => { ran.push({ file, args }); return { code: 0, stdout: args[0] === "--version" ? "codex-cli 0.158.0" : "Logged in using ChatGPT", stderr: "", timedOut: false }; };
  assert.equal((await detectUserCli("codex", { dirs: [bin], run, home, locate: { platform } })).state, "not_installed");
  const script = put(join(bin, "codex"), Buffer.from("#!/bin/sh\nexit 0\n"));
  const status = await detectUserCli("codex", { dirs: [bin], run, home, locate: { platform } });
  assert.deepEqual([status.state, status.path], ["ready", script]);
});

test("platforms without a native installer keep the old answer", posixOnly, async () => {
  store({ "2.1.319": {} });
  assert.equal((await detect({ locate: { platform: "win32" } })).state, "not_installed");
  assert.equal(findClaudeCli({ PATH: bin }, "win32", { knownDirs: [] }, { home }), null);
});

test("the shared modules stay leaves: no import cycle back into the status, the engine or the index", () => {
  const imports = (file: string) => [...readFileSync(new URL(`../lib/userCli/${file}`, import.meta.url), "utf8").matchAll(/^import[^;]*?from "([^"]+)"/gms)].map((m) => m[1]!).filter((spec) => spec.startsWith("."));
  assert.deepEqual(imports("versions.ts"), []);
  assert.deepEqual(imports("claudeStore.ts").sort(), ["./locate.js", "./versions.js"]);
  assert.deepEqual(imports("status.ts").sort(), ["./claudeStore.js", "./locate.js", "./searchPath.js", "./versions.js"]);
});
