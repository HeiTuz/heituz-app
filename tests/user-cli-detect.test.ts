/**
 * User-installed agent CLIs (lib/userCli): how the search path is built for a GUI-launched app, which file counts as the user's CLI,
 * and each state the settings screen has to tell apart. The CLIs here are small shell scripts in a temp directory standing in for
 * Codex and Claude Code; nothing reads a credential file or reaches a real CLI.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import express from "express";
import type { ExecFileOptions } from "node:child_process";
import type { AddressInfo } from "node:net";
import { registerCliRoutes } from "../routes/cli.ts";
import {
  detectUserCli, locateCli, parsePathList, readLoginShellPath, resetUserCliStatusesForTests, resetUserSearchPathForTests,
  userSearchPath, userSearchPathSync, userCliStatuses, versionSupported,
  type ProbeRunner, type UserCliStatus,
} from "../lib/userCli/index.ts";

const posixOnly = { skip: process.platform === "win32" };
let root: string;
let bin: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "imggen2-user-cli-"));
  bin = join(root, "bin");
  mkdirSync(bin);
  resetUserSearchPathForTests();
  resetUserCliStatusesForTests();
});
afterEach(() => { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function fakeCli(name: string, script: string, mode = 0o755, dir = bin): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, mode);
  return path;
}

const CODEX = (version = "0.158.0", login = "echo 'Logged in using ChatGPT'") => `
case "$1" in
  --version) echo "codex-cli ${version}";;
  login) ${login};;
esac`;
const CLAUDE = (version = "2.1.259", auth = '{"loggedIn":true,"authMethod":"claude.ai"}') => `
case "$1" in
  --version) echo "${version} (Claude Code)";;
  auth) echo '${auth}';;
esac`;

// `home` keeps the developer's own native-installer store (~/.local/share/claude/versions) out of the Claude checks.
const detect = (cli: "codex" | "claude", extra: Parameters<typeof detectUserCli>[1] = {}) => detectUserCli(cli, { dirs: [bin], home: root, ...extra });

test("a PATH string keeps absolute directories once, in order", () => {
  assert.deepEqual(parsePathList("/b:/a:relative/dir::/b:/c", "linux"), ["/b", "/a", "/c"]);
  assert.deepEqual(parsePathList(undefined, "linux"), []);
});

test("the login shell is asked for its PATH once, with a fixed command, a hard limit and none of our environment", posixOnly, async () => {
  const shell = fakeCli("zsh", "exit 0", 0o755, root);
  const runs: Array<{ file: string; args: readonly string[]; options: ExecFileOptions }> = [];
  const runShell = async (file: string, args: readonly string[], options: ExecFileOptions) => {
    runs.push({ file, args, options });
    return `welcome banner\n__IMGGEN2_PATH_START__/opt/tools/bin:/Users/me/.local/bin:not/absolute__IMGGEN2_PATH_END__\nbye`;
  };
  const env = { SHELL: shell, PATH: "/usr/bin:/bin", HOME: root, ANTHROPIC_API_KEY: "sk-secret", OPENAI_API_KEY: "sk-other" };
  const deps = { env, runShell, home: root, platform: "darwin" as const };
  assert.deepEqual(await readLoginShellPath(deps), ["/opt/tools/bin", "/Users/me/.local/bin"], "noise around the markers and relative entries are dropped");
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.file, shell);
  assert.equal(runs[0]!.args[0], "-ilc");
  assert.match(String(runs[0]!.args[1]), /printf '%s' "\$PATH"/);
  assert.equal(runs[0]!.options.timeout, 4000);
  assert.equal(runs[0]!.options.maxBuffer, 64 * 1024);
  assert.deepEqual(Object.keys(runs[0]!.options.env as object).sort(), ["HOME", "LANG", "LOGNAME", "PATH", "SHELL", "TERM", "USER"], "no key or token from our environment reaches the user's shell");
});

test("a shell that is not an absolute known shell, a failing shell and Windows all add no directories and run nothing", posixOnly, async () => {
  let runs = 0;
  const runShell = async () => { runs++; return ""; };
  assert.deepEqual(await readLoginShellPath({ shell: "zsh", runShell, platform: "darwin" }), []);
  assert.deepEqual(await readLoginShellPath({ shell: join(root, "evil"), env: {}, runShell, platform: "darwin" }), []);
  const unknownShell = fakeCli("somethingelse", "exit 0", 0o755, root);
  assert.deepEqual(await readLoginShellPath({ shell: unknownShell, runShell, platform: "darwin" }), []);
  const zsh = fakeCli("zsh", "exit 0", 0o755, root);
  assert.deepEqual(await readLoginShellPath({ shell: zsh, runShell: async () => { throw new Error("spawn denied"); }, platform: "darwin" }), []);
  assert.deepEqual(await readLoginShellPath({ shell: zsh, runShell, platform: "win32" }), []);
  assert.equal(runs, 0);
});

test("the search path is the process PATH, then the login shell's, then the usual install directories, and the shell is asked once", posixOnly, async () => {
  const zsh = fakeCli("zsh", "exit 0", 0o755, root);
  let asked = 0;
  const runShell = async () => { asked++; return "__IMGGEN2_PATH_START__/from/shell:/usr/bin__IMGGEN2_PATH_END__"; };
  const deps = { env: { SHELL: zsh, PATH: "/usr/bin:/bin" }, runShell, home: "/Users/me", platform: "darwin" as const };
  const known = (await import("../lib/userCli/searchPath.ts")).wellKnownDirs("/Users/me", "darwin", {});
  assert.equal(userSearchPathSync(deps).includes("/from/shell"), false, "before the shell has answered only the process PATH and the known directories count");
  const dirs = await userSearchPath(deps);
  assert.deepEqual(dirs.slice(0, 3), ["/usr/bin", "/bin", "/from/shell"]);
  assert.deepEqual(dirs.slice(3), known, "then the usual install directories");
  assert.ok(known.includes("/Users/me/.local/bin") && known.includes("/opt/homebrew/bin"));
  assert.equal(new Set(dirs).size, dirs.length, "no directory twice");
  await userSearchPath(deps);
  assert.equal(asked, 1, "the answer is kept");
  await userSearchPath({ ...deps, refresh: true });
  assert.equal(asked, 2, "refresh asks again");
});

test("locate: a runnable file is found; a file that cannot run is told apart from a missing one", posixOnly, () => {
  assert.deepEqual(locateCli("codex", [bin]), { kind: "none", skippedBundled: false });
  const flat = fakeCli("codex", "exit 0", 0o644);
  assert.deepEqual(locateCli("codex", [bin]), { kind: "not_executable", path: flat, reason: "no_execute_bit" });
  const good = join(root, "good");
  mkdirSync(good);
  const path = fakeCli("codex", "exit 0", 0o755, good);
  const found = locateCli("codex", [bin, good]);
  assert.equal(found.kind, "found", "a later directory's runnable file wins over an earlier file that cannot run");
  assert.equal(found.kind === "found" && found.path, path);
  mkdirSync(join(root, "dirs", "claude"), { recursive: true });
  assert.deepEqual(locateCli("claude", [join(root, "dirs")]), { kind: "not_executable", path: join(root, "dirs", "claude"), reason: "not_a_file" });
  const loose = fakeCli("agent", "exit 0", 0o777);
  assert.deepEqual(locateCli("agent", [bin]), { kind: "not_executable", path: loose, reason: "unsafe_location" }, "a world-writable file could have been swapped by anyone");
  assert.equal(locateCli("agent", [bin], { uid: 0 }).kind, "not_executable");
  const group = fakeCli("agent2", "exit 0", 0o775);
  assert.deepEqual(locateCli("agent2", [bin]), { kind: "not_executable", path: group, reason: "unsafe_location" }, "a file its group can rewrite is not run either");
});

test("locate: a directory anyone can write to is only accepted when the user or root owns it", posixOnly, () => {
  const shared = join(root, "shared");
  mkdirSync(shared);
  chmodSync(shared, 0o777);
  fakeCli("tool", "exit 0", 0o755, shared);
  assert.equal(locateCli("tool", [shared]).kind, "found", "owned by the user");
  assert.deepEqual(locateCli("tool", [shared], { uid: 4242 }), { kind: "not_executable", path: join(shared, "tool"), reason: "unsafe_location" }, "owned by someone else");
});

test("locate: a copy inside the app's own tree is never the user's, even through a symlink on the path", posixOnly, () => {
  const appModules = join(root, "app", "node_modules");
  const real = join(appModules, "@openai", "codex", "bin");
  mkdirSync(real, { recursive: true });
  fakeCli("codex.js", "exit 0", 0o755, real);
  const shimDir = join(root, "shim");
  mkdirSync(shimDir);
  symlinkSync(join(real, "codex.js"), join(shimDir, "codex"));
  assert.deepEqual(locateCli("codex", [shimDir], { appRoots: [appModules] }), { kind: "none", skippedBundled: true });
  assert.equal(locateCli("codex", [shimDir], { appRoots: [] }).kind, "found", "the same file is fine when it is not ours");
});

test("supported versions: Codex from 0.157.0; Claude Code 2.1.259 up to, not including, 3.0.0", () => {
  assert.equal(versionSupported("codex", "0.157.0"), true);
  assert.equal(versionSupported("codex", "0.156.9"), false);
  assert.equal(versionSupported("codex", "1.2.0"), true);
  assert.equal(versionSupported("claude", "2.1.258"), false);
  assert.equal(versionSupported("claude", "2.1.259"), true);
  assert.equal(versionSupported("claude", "2.9.0"), true);
  assert.equal(versionSupported("claude", "3.0.0"), false);
});

test("state not_installed: nothing on the path, and a bundled copy counts as nothing", posixOnly, async () => {
  assert.deepEqual(await detect("codex"), { cli: "codex", state: "not_installed", minVersion: "0.157.0" });
  const appModules = join(root, "app", "node_modules");
  const dir = join(appModules, ".bin");
  mkdirSync(dir, { recursive: true });
  fakeCli("codex", CODEX(), 0o755, dir);
  const status = await detectUserCli("codex", { dirs: [dir], locate: { appRoots: [appModules] } });
  assert.deepEqual([status.state, status.reason], ["not_installed", "only_bundled_copy"]);
});

test("state not_executable: no execute bit, or a file that fails to answer --version", posixOnly, async () => {
  const flat = fakeCli("codex", CODEX(), 0o644);
  assert.deepEqual(await detect("codex"), { cli: "codex", state: "not_executable", path: flat, reason: "no_execute_bit", minVersion: "0.157.0" });
  rmSync(flat);
  fakeCli("codex", "exit 3");
  const broken = await detect("codex");
  assert.deepEqual([broken.state, broken.reason], ["not_executable", "version_failed"]);
  rmSync(join(bin, "codex"));
  writeFileSync(join(bin, "codex"), "#!/definitely/not/an/interpreter\n");
  chmodSync(join(bin, "codex"), 0o755);
  const noInterpreter = await detect("codex");
  assert.equal(noInterpreter.state, "not_executable", "a script whose interpreter is gone cannot run");
});

test("state unsupported_version: it runs, but the version is outside what the app was checked with", posixOnly, async () => {
  fakeCli("codex", CODEX("0.100.0"));
  const old = await detect("codex");
  assert.deepEqual([old.state, old.version, old.minVersion, old.reason], ["unsupported_version", "0.100.0", "0.157.0", "older_than_supported"]);
  fakeCli("claude", CLAUDE("3.0.1"));
  const newer = await detect("claude");
  assert.deepEqual([newer.state, newer.reason], ["unsupported_version", "newer_than_checked"], "newer than the range the app was checked with is told apart from too old");
  fakeCli("claude", CLAUDE("2.0.9"));
  const older = await detect("claude");
  assert.deepEqual([older.state, older.reason], ["unsupported_version", "older_than_supported"]);
});

test("state not_logged_in: Codex says so in its own words; Claude Code is logged out or signed in with something other than a claude.ai account", posixOnly, async () => {
  fakeCli("codex", CODEX("0.158.0", "echo 'Not logged in' >&2; exit 1"));
  const codex = await detect("codex");
  assert.deepEqual([codex.state, codex.version], ["not_logged_in", "0.158.0"]);
  fakeCli("claude", CLAUDE("2.1.259", '{"loggedIn":false}'));
  assert.equal((await detect("claude")).state, "not_logged_in");
  fakeCli("claude", CLAUDE("2.1.259", '{"loggedIn":true,"authMethod":"api_key"}'));
  assert.equal((await detect("claude")).state, "not_logged_in", "an API key is not the account the MPW engine runs on");
});

test("state ready, with the path and version it was found at", posixOnly, async () => {
  const codexPath = fakeCli("codex", CODEX());
  const claudePath = fakeCli("claude", CLAUDE());
  assert.deepEqual(await detect("codex"), { cli: "codex", state: "ready", path: codexPath, version: "0.158.0", minVersion: "0.157.0" });
  assert.deepEqual(await detect("claude"), { cli: "claude", state: "ready", path: claudePath, version: "2.1.259", minVersion: "2.1.259" });
});

test("state check_failed: a probe that times out or answers in a shape we cannot read is not a verdict on the install", posixOnly, async () => {
  fakeCli("codex", "echo 'no digits here'");
  assert.deepEqual([(await detect("codex")).state, (await detect("codex")).reason], ["check_failed", "version_unreadable"]);
  fakeCli("codex", CODEX("0.158.0", "echo 'unexpected'; exit 2"));
  assert.deepEqual([(await detect("codex")).state, (await detect("codex")).reason], ["check_failed", "login_unreadable"]);
  const timesOut: ProbeRunner = async () => ({ code: null, stdout: "", stderr: "", timedOut: true });
  assert.equal((await detect("codex", { run: timesOut })).reason, "version_timeout");
  let calls = 0;
  const loginTimesOut: ProbeRunner = async () => (++calls === 1 ? { code: 0, stdout: "codex-cli 0.158.0", stderr: "", timedOut: false } : { code: null, stdout: "", stderr: "", timedOut: true });
  assert.equal((await detect("codex", { run: loginTimesOut })).reason, "login_timeout");
});

test("the CLI is probed with the user's search path and none of our environment", posixOnly, async () => {
  process.env.IMGGEN2_TEST_SECRET = "must-not-leak";
  try {
    const dump = join(root, "env.txt");
    fakeCli("codex", `/usr/bin/env > '${dump}'\n${CODEX()}`);
    assert.equal((await detect("codex")).state, "ready");
    const seen = readFileSync(dump, "utf8");
    assert.doesNotMatch(seen, /IMGGEN2_TEST_SECRET|must-not-leak/);
    assert.match(seen, new RegExp(`^PATH=${bin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
  } finally { delete process.env.IMGGEN2_TEST_SECRET; }
});

test("the CLI is told where its own login lives when the user moved it (CODEX_HOME, CLAUDE_CONFIG_DIR)", posixOnly, async () => {
  const saved = { codex: process.env.CODEX_HOME, claude: process.env.CLAUDE_CONFIG_DIR };
  process.env.CODEX_HOME = join(root, "codex-home");
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude-config");
  try {
    const dump = join(root, "env2.txt");
    fakeCli("codex", `/usr/bin/env > '${dump}'\n${CODEX()}`);
    assert.equal((await detect("codex")).state, "ready");
    const seen = readFileSync(dump, "utf8");
    assert.match(seen, new RegExp(`^CODEX_HOME=${join(root, "codex-home").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
    assert.match(seen, /^CLAUDE_CONFIG_DIR=/m);
  } finally {
    for (const [key, value] of [["CODEX_HOME", saved.codex], ["CLAUDE_CONFIG_DIR", saved.claude]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("two asks at once share one round of probes", posixOnly, async () => {
  fakeCli("codex", CODEX());
  let runs = 0;
  const run: ProbeRunner = async () => { runs++; return { code: 0, stdout: "codex-cli 0.158.0", stderr: "", timedOut: false }; };
  const deps = { dirs: [bin], run, home: root };
  const [a, b] = await Promise.all([userCliStatuses({ refresh: true, deps }), userCliStatuses({ refresh: true, deps })]);
  assert.equal(a, b, "the same answer, not two");
  assert.equal(runs, 2, "one --version and one login probe for the one CLI that exists");
});

test("when the quick search finds nothing, the login shell's PATH is asked and its directory is searched", posixOnly, async () => {
  const shellDir = join(root, "from-shell");
  mkdirSync(shellDir);
  const path = fakeCli("codex", CODEX(), 0o755, shellDir);
  const zsh = fakeCli("zsh", "exit 0", 0o755, root);
  const search = { env: { SHELL: zsh, PATH: bin }, home: root, platform: "darwin" as const, knownDirs: [] as string[],
    runShell: async () => `__IMGGEN2_PATH_START__${shellDir}__IMGGEN2_PATH_END__` };
  const status = await detectUserCli("codex", { search });
  assert.deepEqual([status.state, status.path], ["ready", path]);
});

test("GET /api/cli/status reports each CLI, uses the paths an environment variable names, and answers from a short-lived cache until refreshed", posixOnly, async () => {
  const codexPath = fakeCli("codex", CODEX());
  const claudePath = fakeCli("claude-here", CLAUDE("2.1.100"));
  const saved = { codex: process.env.IMGGEN2_CODEX_CLI, claude: process.env.IMGGEN2_MPW_CLAUDE_CLI };
  process.env.IMGGEN2_CODEX_CLI = codexPath;
  process.env.IMGGEN2_MPW_CLAUDE_CLI = claudePath;
  const app = express();
  registerCliRoutes(app);
  const server = await new Promise<import("node:http").Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const body = await (await fetch(`${base}/api/cli/status`)).json() as { cli: Record<string, UserCliStatus> };
    assert.deepEqual([body.cli.codex!.state, body.cli.claude!.state], ["ready", "unsupported_version"]);
    rmSync(codexPath);
    const cached = await (await fetch(`${base}/api/cli/status`)).json() as { cli: Record<string, UserCliStatus> };
    assert.equal(cached.cli.codex!.state, "ready", "the next poll does not start the probes again");
    const fresh = await (await fetch(`${base}/api/cli/status?refresh=1`)).json() as { cli: Record<string, UserCliStatus> };
    assert.equal(fresh.cli.codex!.state, "not_installed");
    assert.equal((await userCliStatuses()).length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of [["IMGGEN2_CODEX_CLI", saved.codex], ["IMGGEN2_MPW_CLAUDE_CLI", saved.claude]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
