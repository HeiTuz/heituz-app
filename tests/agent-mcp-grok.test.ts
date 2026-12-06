import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { it } from "node:test";
import { addArgs, agentMcpStatus, registerAgentMcp, unregisterAgentMcp, type McpLaunch } from "../lib/agentMcp.ts";
import type { ProbeResult, ProbeRunner } from "../lib/userCli/status.ts";

const ok = (stdout = ""): ProbeResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const launch: McpLaunch = { exe: process.execPath, cli: "/fixture/imggen2.js", electron: true };

async function fixture(work: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-grok-"));
  const previous = process.env.IMGGEN2_CONFIG_DIR;
  process.env.IMGGEN2_CONFIG_DIR = dir;
  try { await work(dir); }
  finally {
    if (previous === undefined) delete process.env.IMGGEN2_CONFIG_DIR;
    else process.env.IMGGEN2_CONFIG_DIR = previous;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function fakeGrok() {
  let registered = "";
  const run: ProbeRunner = async (_file, args) => {
    if (args[1] === "list") {
      assert.deepEqual(args, ["mcp", "list"]);
      return ok(registered ? `heituz: ${registered} mcp\nother: /other mcp\n` : "No MCP servers configured");
    }
    if (args[1] === "remove") {
      assert.deepEqual(args, ["mcp", "remove", "heituz", "-s", "user"]);
      registered = ""; return ok();
    }
    assert.deepEqual(args.slice(0, 6), ["mcp", "add", "heituz", "-s", "user", "--"]);
    assert.equal(args.length, 8); assert.equal(args[7], "mcp");
    registered = args[6] ?? ""; return ok();
  };
  return { run, locate: async () => "/fixture/grok", launch };
}

it("Grok uses a stable executable across bundle updates and disconnects through its CLI", async () => {
  await fixture(async (dir) => {
    const script = join(dir, "old 'bundle.js"), updated = join(dir, "new bundle.js");
    await writeFile(script, 'console.log(JSON.stringify([process.argv.slice(2), process.env.ELECTRON_RUN_AS_NODE]));');
    await writeFile(updated, 'console.log("updated");');
    const deps = { ...fakeGrok(), launch: { ...launch, cli: script } };
    const first = await registerAgentMcp("grok", deps);
    assert.equal(first.ok, true); assert.equal(first.status.state, "registered");
    const command = addArgs("grok", deps.launch)[6];
    assert.ok(command); assert.equal(command, join(dir, "bin", "heituz"));
    const withoutNode = join(dir, "without-node");
    await mkdir(withoutNode);
    const fallbackEnv = { ...process.env, PATH: withoutNode };
    const result = await promisify(execFile)(command, ["mcp", "two words"], { env: fallbackEnv });
    assert.deepEqual(JSON.parse(result.stdout), [["mcp", "two words"], "1"]);
    assert.equal((await stat(command)).mode & 0o777, 0o700);
    const next = await registerAgentMcp("grok", { ...deps, launch: { ...launch, cli: updated } });
    assert.equal(next.ok, true); assert.equal(addArgs("grok", launch)[6], command);
    assert.equal((await promisify(execFile)(command, ["mcp"], { env: fallbackEnv })).stdout, "updated\n");
    assert.equal((await unregisterAgentMcp("grok", deps)).status.state, "not_registered");
  });
});

it("Grok list distinguishes missing, other installs, failed checks and unrelated server names", async () => {
  await fixture(async (dir) => {
    const deps = fakeGrok();
    assert.equal((await agentMcpStatus("grok", { ...deps, locate: async () => null })).state, "cli_missing");
    for (const [stdout, state] of [
      ["heituz-extra: /old mcp", "not_registered"],
      ["heituz: /old mcp\nother: " + join(dir, "bin", "heituz"), "registered_elsewhere"],
      ["heituz:\n  Command: " + join(dir, "bin", "heituz"), "registered"],
    ]) assert.equal((await agentMcpStatus("grok", { ...deps, run: async () => ok(stdout) })).state, state);
    const failed: ProbeRunner = async () => ({ ...ok(), code: 2 });
    assert.equal((await agentMcpStatus("grok", { ...deps, run: failed })).state, "check_failed");
  });
});

it("Grok reports add, remove, verification and shim failures without touching agent configuration", async () => {
  await fixture(async (dir) => {
    const deps = fakeGrok();
    for (const [operation, code] of [["add", "AGENT_MCP_ADD_FAILED"], ["remove", "AGENT_MCP_REMOVE_FAILED"], ["list", "AGENT_MCP_VERIFY_FAILED"]]) {
      const run: ProbeRunner = async (file, args, options) => args[1] === operation ? { ...ok(), code: 2 } : deps.run(file, args, options);
      const result = await registerAgentMcp("grok", { ...deps, run });
      assert.equal(result.ok, false); if (!result.ok) assert.equal(result.code, code);
    }
    const config = join(dir, "blocked");
    await writeFile(config, "unchanged");
    process.env.IMGGEN2_CONFIG_DIR = config;
    const result = await registerAgentMcp("grok", { ...deps, run: async () => assert.fail("no CLI mutation before shim is ready") });
    assert.equal(result.ok, false); if (!result.ok) assert.equal(result.code, "AGENT_MCP_SHIM_FAILED");
    assert.equal(await readFile(config, "utf8"), "unchanged");
  });
});
