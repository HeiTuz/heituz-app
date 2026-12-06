import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, it } from "node:test";
import { addArgs, agentMcpStatus, ensureCodexTimeout, registerAgentMcp, unregisterAgentMcp, type McpLaunch } from "../lib/agentMcp.ts";
import { installMcpProxy, mcpProxyLaunchPath } from "../lib/mcpProxyInstall.ts";
import type { ProbeResult } from "../lib/userCli/status.ts";

const LAUNCH: McpLaunch = { exe: "/Applications/HeiTuz.app/Contents/MacOS/HeiTuz", cli: "/Applications/HeiTuz.app/Contents/Resources/app/bin/imggen2.js", electron: true };
const ok = (stdout = ""): ProbeResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const no = (stderr = "not found"): ProbeResult => ({ code: 1, stdout: "", stderr, timedOut: false });
/** Only ever written into config dirs and fixtures; the wrapper must carry it over but never print it. */
const LAN_TOKEN = "imggen2-test-lan-token";

/** A fake CLI: records every call, keeps the registered command, answers `mcp get` from it. */
function fakeCli() {
  const calls: string[][] = [];
  let registered: string | null = null;
  const run = async (_file: string, args: readonly string[]) => {
    calls.push([...args]);
    if (args[1] === "get") return registered ? ok("heituz:\n  Command: " + registered) : no();
    if (args[1] === "remove") { const had = registered !== null; registered = null; return had ? ok() : no(); }
    if (args[1] === "add") { registered = args.slice(args.indexOf("--") + 1).join(" "); return ok(); }
    return no("unknown");
  };
  return { calls, run, set: (command: string | null) => { registered = command; } };
}

/** A stand-in for the proxy runtime sources the package ships under desktop/mcp-proxy/. */
async function fakeProxySource(dir: string): Promise<string> {
  const source = join(dir, "proxy-source");
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "proxy.mjs"), "console.log(JSON.stringify({ argv: process.argv.slice(2) }));\n");
  await writeFile(join(source, "helper.mjs"), "export const helper = true;\n");
  return source;
}

/** Points IMGGEN2_CONFIG_DIR (and the values the wrapper carries over) at the fixture, then restores them. */
async function fixture(work: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-agent-mcp-"));
  const previous = {
    config: process.env.IMGGEN2_CONFIG_DIR,
    server: process.env.IMGGEN2_SERVER,
    token: process.env.IMGGEN2_LAN_TOKEN,
  };
  process.env.IMGGEN2_CONFIG_DIR = dir;
  process.env.IMGGEN2_SERVER = "127.0.0.1:0";
  process.env.IMGGEN2_LAN_TOKEN = LAN_TOKEN;
  try { await work(dir); }
  finally {
    if (previous.config === undefined) delete process.env.IMGGEN2_CONFIG_DIR; else process.env.IMGGEN2_CONFIG_DIR = previous.config;
    if (previous.server === undefined) delete process.env.IMGGEN2_SERVER; else process.env.IMGGEN2_SERVER = previous.server;
    if (previous.token === undefined) delete process.env.IMGGEN2_LAN_TOKEN; else process.env.IMGGEN2_LAN_TOKEN = previous.token;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe("connecting an agent to this app's MCP server", () => {
  it("registers every CLI with the stable wrapper in an installed app and directly in development", async () => {
    await fixture(async (dir) => {
      const stable = join(dir, "bin", "heituz");
      assert.deepEqual(addArgs("claude", LAUNCH), ["mcp", "add", "--scope", "user", "heituz", "--", stable, "mcp"]);
      assert.deepEqual(addArgs("codex", LAUNCH), ["mcp", "add", "heituz", "--", stable, "mcp"]);
      assert.deepEqual(addArgs("grok", LAUNCH), ["mcp", "add", "heituz", "-s", "user", "--", stable, "mcp"]);
      assert.deepEqual(addArgs("claude", { ...LAUNCH, electron: false }), ["mcp", "add", "--scope", "user", "heituz", "--", LAUNCH.exe, LAUNCH.cli, "mcp"]);
      assert.deepEqual(addArgs("codex", { ...LAUNCH, electron: false }), ["mcp", "add", "heituz", "--", LAUNCH.exe, LAUNCH.cli, "mcp"]);
    });
  });

  it("installs the launch record and proxy scripts under the config dir with owner-only permissions", async () => {
    await fixture(async (dir) => {
      const source = await fakeProxySource(dir);
      const appId = resolve(LAUNCH.exe, "..", "..", "..");
      assert.deepEqual(await installMcpProxy(dir, LAUNCH, { sourceDir: source }), { appId });
      const record = JSON.parse(await readFile(join(dir, "mcp", "launch.json"), "utf8"));
      assert.deepEqual(record, { v: 1, appId, exe: LAUNCH.exe, cli: LAUNCH.cli, electron: true, writtenAt: record.writtenAt });
      assert.ok(typeof record.writtenAt === "string" && !Number.isNaN(Date.parse(record.writtenAt)));
      assert.equal((await stat(join(dir, "mcp"))).mode & 0o777, 0o700);
      assert.equal((await stat(join(dir, "mcp", "proxy"))).mode & 0o777, 0o700);
      assert.equal((await stat(join(dir, "mcp", "launch.json"))).mode & 0o777, 0o600);
      assert.equal((await stat(mcpProxyLaunchPath(dir))).mode & 0o777, 0o600);
      assert.deepEqual(await readdir(join(dir, "mcp", "proxy")), ["helper.mjs", "proxy.mjs"]);
      assert.deepEqual((await readdir(join(dir, "mcp"))).sort(), ["launch.json", "proxy"], "the atomic write leaves no temporary files behind");
      assert.deepEqual(await installMcpProxy(dir, { ...LAUNCH, electron: false }, { sourceDir: source }), null, "a development run installs nothing");
    });
  });

  it("refuses a missing or empty proxy source and leaves the config dir untouched", async () => {
    await fixture(async (dir) => {
      await assert.rejects(installMcpProxy(dir, LAUNCH, { sourceDir: join(dir, "missing") }));
      const empty = join(dir, "empty-source");
      await mkdir(empty);
      await writeFile(join(empty, "readme.txt"), "not a proxy");
      await assert.rejects(installMcpProxy(dir, LAUNCH, { sourceDir: empty }));
      assert.deepEqual(await readdir(dir), ["empty-source"], "a refused install writes nothing");
    });
  });

  it("tells registered to this app, registered to another install, not registered and a missing CLI apart", async () => {
    await fixture(async (dir) => {
      const stable = join(dir, "bin", "heituz");
      const cli = fakeCli();
      const deps = { run: cli.run, locate: async () => "/usr/local/bin/claude", launch: LAUNCH };
      assert.equal((await agentMcpStatus("claude", deps)).state, "not_registered");
      cli.set(stable + " mcp");
      assert.equal((await agentMcpStatus("claude", deps)).state, "registered");
      cli.set(LAUNCH.exe + " " + LAUNCH.cli + " mcp");
      assert.equal((await agentMcpStatus("claude", deps)).state, "registered_elsewhere", "an older install's direct Electron command is not this install's");
      assert.deepEqual(await agentMcpStatus("codex", { ...deps, locate: async () => null }), { cli: "codex", state: "cli_missing" });
      const slow = await agentMcpStatus("claude", { ...deps, run: async () => ({ code: null, stdout: "", stderr: "", timedOut: true }) });
      assert.equal(slow.state, "check_failed");
      assert.equal((await agentMcpStatus("claude", { ...deps, launch: { ...LAUNCH, electron: false } })).state, "registered", "development still judges by the direct command");
    });
  });

  it("re-registers over an older install through the stable wrapper with the proxy installed, then removes it on disconnect", async () => {
    await fixture(async (dir) => {
      const source = await fakeProxySource(dir);
      const cli = fakeCli();
      cli.set("/old/bin/imggen2.js mcp");
      const deps = { run: cli.run, locate: async () => "/usr/local/bin/claude", launch: LAUNCH, proxySource: source };
      const connected = await registerAgentMcp("claude", deps);
      assert.ok(connected.ok);
      assert.equal(connected.status.state, "registered");
      assert.deepEqual(cli.calls.map((args) => args[1]), ["remove", "add", "get"]);
      const stable = join(dir, "bin", "heituz");
      const add = cli.calls.find((args) => args[1] === "add");
      assert.ok(add);
      assert.deepEqual(add, ["mcp", "add", "--scope", "user", "heituz", "--", stable, "mcp"]);
      assert.ok(!add.some((argument) => argument.includes(LAN_TOKEN)), "the token never reaches the CLI command line");
      const appId = resolve(LAUNCH.exe, "..", "..", "..");
      const wrapper = await readFile(stable, "utf8");
      assert.ok(wrapper.includes("exec node '" + mcpProxyLaunchPath(dir) + "' --config '" + dir + "' --app '" + appId + "'"));
      assert.ok(wrapper.includes("if command -v node >/dev/null 2>&1 && node -e"));
      assert.ok(wrapper.includes("export ELECTRON_RUN_AS_NODE=1"));
      assert.ok(wrapper.includes("exec '" + LAUNCH.exe + "' '" + LAUNCH.cli + "' \"$@\""));
      assert.ok(wrapper.includes("export IMGGEN2_CONFIG_DIR='" + dir + "'"));
      assert.ok(wrapper.includes("export IMGGEN2_SERVER='127.0.0.1:0'"));
      assert.ok(wrapper.includes("export IMGGEN2_LAN_TOKEN='" + LAN_TOKEN + "'"));
      assert.equal((await stat(stable)).mode & 0o777, 0o700);
      assert.equal((await stat(join(dir, "bin"))).mode & 0o777, 0o700);
      const gone = await unregisterAgentMcp("claude", deps);
      assert.equal(gone.status.state, "not_registered");
      const missing = await registerAgentMcp("claude", { ...deps, locate: async () => null });
      assert.deepEqual([missing.ok, missing.ok === false ? missing.code : null], [false, "AGENT_CLI_MISSING"]);
    });
  });

  it("fails registration instead of silently falling back when the proxy sources are missing", async () => {
    await fixture(async (dir) => {
      const cli = fakeCli();
      const deps = { run: cli.run, locate: async () => "/usr/local/bin/claude", launch: LAUNCH, proxySource: join(dir, "missing") };
      const failed = await registerAgentMcp("claude", deps);
      assert.deepEqual([failed.ok, failed.ok === false ? failed.code : null], [false, "AGENT_MCP_SHIM_FAILED"]);
      assert.deepEqual(cli.calls, [], "no CLI mutation before the shim is ready");
      assert.ok(!(await readdir(dir)).includes("mcp"), "a failed install writes nothing into the config dir");
    });
  });

  it("quotes runtime paths that contain quotes and keeps the launch record intact", async () => {
    await fixture(async (dir) => {
      const weird: McpLaunch = { ...LAUNCH, exe: "/Applications/It's HeiTuz.app/Contents/MacOS/HeiTuz" };
      const cli = fakeCli();
      const connected = await registerAgentMcp("claude", { run: cli.run, locate: async () => "/usr/local/bin/claude", launch: weird, proxySource: await fakeProxySource(dir) });
      assert.ok(connected.ok);
      const wrapper = await readFile(join(dir, "bin", "heituz"), "utf8");
      assert.ok(wrapper.includes("exec '/Applications/It'\\''s HeiTuz.app/Contents/MacOS/HeiTuz' "), "the runtime path is shell-quoted");
      assert.equal(JSON.parse(await readFile(join(dir, "mcp", "launch.json"), "utf8")).appId, resolve(weird.exe, "..", "..", ".."));
    });
  });

  it("runs the proxy through supported system node and falls back when node is missing or too old", async () => {
    await fixture(async (dir) => {
      const source = await fakeProxySource(dir);
      const cli = fakeCli();
      const register = (launch: McpLaunch) => registerAgentMcp("claude", { run: cli.run, locate: async () => "/usr/local/bin/claude", launch, proxySource: source });
      const connected = await register(LAUNCH);
      assert.ok(connected.ok);
      const wrapper = join(dir, "bin", "heituz");
      const appId = resolve(LAUNCH.exe, "..", "..", "..");
      const viaNode = await promisify(execFile)(wrapper, ["mcp"], { env: process.env });
      assert.deepEqual(JSON.parse(viaNode.stdout), { argv: ["--config", dir, "--app", appId] });
      assert.ok(!viaNode.stdout.includes(LAN_TOKEN), "the proxy run does not echo the token");
      const fakeExe = join(dir, "fake-runtime");
      await writeFile(fakeExe, '#!/bin/sh\necho FALLBACK "$@"\necho "RUN_AS_NODE=${ELECTRON_RUN_AS_NODE-unset}"\n', { mode: 0o700 });
      const reconnected = await register({ ...LAUNCH, exe: fakeExe, cli: join(dir, "fake-cli.js") });
      assert.ok(reconnected.ok);
      const withoutNode = join(dir, "no-node-on-path");
      await mkdir(withoutNode);
      const direct = await promisify(execFile)(wrapper, ["mcp"], { env: { PATH: withoutNode } });
      assert.match(direct.stdout, /FALLBACK .*fake-cli\.js mcp/);
      assert.ok(direct.stdout.includes("RUN_AS_NODE=1"));
      assert.ok(!direct.stdout.includes("mcp/proxy"), "the fallback never reaches the proxy");
      assert.ok(!direct.stdout.includes(LAN_TOKEN));
      const oldNode = join(dir, "old-node-on-path");
      await mkdir(oldNode);
      await writeFile(join(oldNode, "node"), '#!/bin/sh\nif [ "$1" = "-e" ]; then exit 1; fi\necho OLD_NODE_SHOULD_NOT_RUN\n', { mode: 0o700 });
      const oldDirect = await promisify(execFile)(wrapper, ["mcp"], { env: { PATH: oldNode } });
      assert.match(oldDirect.stdout, /FALLBACK .*fake-cli\.js mcp/);
      assert.ok(!oldDirect.stdout.includes("OLD_NODE_SHOULD_NOT_RUN"));
    });
  });

  it("gives Codex its 600 s tool timeout once, after a backup, and leaves other sections alone", async () => {
    await fixture(async (dir) => {
      const codexHome = join(dir, "codex");
      await mkdir(codexHome, { recursive: true });
      const config = join(codexHome, "config.toml");
      const before = 'model = "x"\n\n[mcp_servers.heituz]\ncommand = "/a"\n\n[mcp_servers.other]\ncommand = "/b"\n';
      await writeFile(config, before);
      const cli = fakeCli();
      const connected = await registerAgentMcp("codex", { run: cli.run, locate: async () => "/usr/local/bin/codex", launch: LAUNCH, codexConfig: config, proxySource: await fakeProxySource(dir) });
      assert.ok(connected.ok);
      assert.equal(connected.status.state, "registered");
      const after = 'model = "x"\n\n[mcp_servers.heituz]\ntool_timeout_sec = 600\ncommand = "/a"\n\n[mcp_servers.other]\ncommand = "/b"\n';
      assert.equal(await readFile(config, "utf8"), after);
      assert.equal(await readFile(config + ".heituz-backup", "utf8"), before);
      assert.equal(await ensureCodexTimeout(config), true);
      assert.equal(await readFile(config, "utf8"), after, "a second time adds nothing");
      assert.equal(await ensureCodexTimeout(join(dir, "missing.toml")), false);
    });
  });
});
