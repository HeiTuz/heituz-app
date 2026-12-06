import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectUserCli, runProbe, type ProbeResult, type ProbeRunner, type UserCliName } from "./userCli/status.js";
import { userSearchPath } from "./userCli/searchPath.js";
import { locateCli } from "./userCli/locate.js";
import { resolveConfigDir } from "./appPaths.js";
import { installMcpProxy, mcpProxyLaunchPath } from "./mcpProxyInstall.js";

/**
 * "Connect an agent" (MCP M5): registers this app's MCP server (`heituz mcp`) with the
 * agent CLIs the user installed, through their own official commands (`claude mcp add`, `codex mcp add`), never by writing their
 * settings ourselves. The one exception is Codex's tool timeout: its CLI cannot set it, so after a registration the line
 * `tool_timeout_sec = 600` is added under `[mcp_servers.heituz]` (its 60 s default cuts an image generation off), after a backup.
 * It runs only when the user presses the button (routes/agentMcp.ts, loopback callers only).
 *
 * An installed (Electron) app registers every CLI with the same stable command under the config dir; that
 * wrapper prefers the resident proxy (lib/mcpProxyInstall.ts) so an app update can replace the bundle without
 * dropping the connection, and falls back to running this runtime directly when the proxy cannot run.
 */

export const AGENT_MCP_NAME = "heituz";
export type AgentCliName = UserCliName | "grok";
export const AGENT_CLIS: readonly AgentCliName[] = ["claude", "codex", "grok"];
const CODEX_TIMEOUT_LINE = "tool_timeout_sec = 600";
const COMMAND_TIMEOUT_MS = 20_000;

export type AgentMcpState = "registered" | "registered_elsewhere" | "not_registered" | "cli_missing" | "check_failed";

export interface AgentMcpStatus {
  readonly cli: AgentCliName;
  readonly state: AgentMcpState;
  /** The CLI found on the user's search path, when there is one. */
  readonly cliPath?: string;
}

export interface AgentMcpDeps {
  readonly run?: ProbeRunner;
  /** The CLI's path, or null when it is not installed. Default: the same search the settings' CLI status uses. */
  readonly locate?: (cli: AgentCliName) => Promise<string | null>;
  readonly launch?: McpLaunch;
  readonly codexConfig?: string;
  /** Where installMcpProxy copies the proxy runtime from; tests point it at a fixture (default: the package's desktop/mcp-proxy). */
  readonly proxySource?: string;
}

/** How an agent starts this app's MCP server: the app's own runtime (Electron run as Node, or Node in development) and its CLI file. */
export interface McpLaunch { readonly exe: string; readonly cli: string; readonly electron: boolean }

export function currentLaunch(): McpLaunch {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  return { exe: process.execPath, cli: join(root, "bin", "imggen2.js"), electron: Boolean(process.versions.electron) };
}

async function defaultLocate(cli: AgentCliName): Promise<string | null> {
  if (cli === "grok") {
    const found = locateCli(cli, await userSearchPath());
    return found.kind === "found" ? found.path : null;
  }
  const status = await detectUserCli(cli);
  return status.state === "not_installed" || !status.path ? null : status.path;
}

async function env(): Promise<NodeJS.ProcessEnv> {
  const where = Object.fromEntries(["CODEX_HOME", "CLAUDE_CONFIG_DIR"].flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])));
  return { HOME: homedir(), PATH: (await userSearchPath()).join(delimiter), TMPDIR: tmpdir(), LANG: process.env.LANG ?? "en_US.UTF-8", NO_COLOR: "1", ...where };
}

/** The arguments that register this app with one CLI: an installed app points every CLI at the stable wrapper, development at this runtime directly. */
export function addArgs(cli: AgentCliName, launch: McpLaunch): string[] {
  const command = launch.electron || cli === "grok" ? [stableCommand(), "mcp"] : [launch.exe, launch.cli, "mcp"];
  if (cli === "grok") return ["mcp", "add", AGENT_MCP_NAME, "-s", "user", "--", ...command];
  const scope = cli === "claude" ? ["--scope", "user"] : [];
  return ["mcp", "add", ...scope, AGENT_MCP_NAME, "--", ...command];
}

const removeArgs = (cli: AgentCliName): string[] => (cli === "claude" ? ["mcp", "remove", "--scope", "user", AGENT_MCP_NAME] : cli === "grok" ? ["mcp", "remove", AGENT_MCP_NAME, "-s", "user"] : ["mcp", "remove", AGENT_MCP_NAME]);

function stableCommand(): string {
  return join(resolveConfigDir(), "bin", "heituz");
}

/**
 * The registered path stays fixed while an app update replaces the bundle at its installed path. An installed
 * app first installs the resident proxy and, when a system Node is on
 * the path, the wrapper runs it; without the proxy sources it runs the runtime directly, as before. The
 * IMGGEN2_* values the server expects are carried over but never printed.
 */
async function writeStableCommand(launch: McpLaunch, proxySource?: string): Promise<void> {
  const configDir = resolveConfigDir();
  const command = join(configDir, "bin", "heituz");
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const environment = ["IMGGEN2_CONFIG_DIR", "IMGGEN2_SERVER", "IMGGEN2_LAN_TOKEN"].flatMap((key) => {
    const value = process.env[key];
    return value ? [`export ${key}=${quote(value)}`] : [];
  });
  const appId = launch.electron ? ((await installMcpProxy(configDir, launch, proxySource === undefined ? {} : { sourceDir: proxySource }))?.appId ?? null) : null;
  const lines = ["#!/bin/sh", ...environment];
  if (appId !== null) {
    lines.push(
      "if command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(\".\")[0]) >= 22 ? 0 : 1)' >/dev/null 2>&1; then",
      `  exec node ${quote(mcpProxyLaunchPath(configDir))} --config ${quote(configDir)} --app ${quote(appId)}`,
      "fi",
      "export ELECTRON_RUN_AS_NODE=1",
      `exec ${quote(launch.exe)} ${quote(launch.cli)} "$@"`, "");
  } else {
    if (launch.electron) lines.push("export ELECTRON_RUN_AS_NODE=1");
    lines.push(`exec ${quote(launch.exe)} ${quote(launch.cli)} "$@"`, "");
  }
  await mkdir(dirname(command), { recursive: true, mode: 0o700 });
  await writeFile(command, lines.join("\n"), { mode: 0o700 });
  await chmod(command, 0o700);
}

async function context(cli: AgentCliName, deps: AgentMcpDeps) {
  const path = await (deps.locate ?? defaultLocate)(cli);
  const run = deps.run ?? runProbe;
  const options = { env: await env(), timeout: COMMAND_TIMEOUT_MS, maxBuffer: 256 * 1024 };
  return { path, exec: (args: string[]) => run(path!, args, options) };
}

export async function agentMcpStatus(cli: AgentCliName, deps: AgentMcpDeps = {}): Promise<AgentMcpStatus> {
  const { path, exec } = await context(cli, deps);
  if (!path) return { cli, state: "cli_missing" };
  const launch = deps.launch ?? currentLaunch();
  const probe = await exec(cli === "grok" ? ["mcp", "list"] : ["mcp", "get", AGENT_MCP_NAME]);
  if (probe.timedOut || probe.error) return { cli, state: "check_failed", cliPath: path };
  if (probe.code !== 0) return { cli, state: cli === "grok" ? "check_failed" : "not_registered", cliPath: path };
  if (cli === "grok") {
    const lines = probe.stdout.split("\n");
    const at = lines.findIndex((line) => /^\s*(?:[-*]\s*)?heituz(?=[:\s]|$)/.test(line));
    if (at < 0) return { cli, state: "not_registered", cliPath: path };
    const end = lines.findIndex((line, i) => i > at && /^\S|^\s*[-*]\s/.test(line));
    const entry = lines.slice(at, end < 0 ? undefined : end).join("\n");
    return { cli, state: entry.includes(stableCommand()) ? "registered" : "registered_elsewhere", cliPath: path };
  }
  const marker = launch.electron ? stableCommand() : launch.cli;
  return { cli, state: `${probe.stdout}\n${probe.stderr}`.includes(marker) ? "registered" : "registered_elsewhere", cliPath: path };
}

/** Adds the timeout line under the heituz section of Codex's config, once, after copying the file aside. */
export async function ensureCodexTimeout(configPath: string): Promise<boolean> {
  const text = await readFile(configPath, "utf8").catch(() => null);
  if (text === null) return false;
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.trim() === `[mcp_servers.${AGENT_MCP_NAME}]`);
  if (at < 0) return false;
  const end = lines.findIndex((line, i) => i > at && /^\s*\[/.test(line));
  const section = lines.slice(at + 1, end < 0 ? undefined : end);
  if (section.some((line) => /^\s*tool_timeout_sec\s*=/.test(line))) return true;
  await writeFile(`${configPath}.heituz-backup`, text, { mode: 0o600 });
  lines.splice(at + 1, 0, CODEX_TIMEOUT_LINE);
  await writeFile(configPath, lines.join("\n"));
  return true;
}

export type AgentMcpChange = { readonly ok: true; readonly status: AgentMcpStatus } | { readonly ok: false; readonly code: string; readonly reason?: string; readonly status: AgentMcpStatus };

function probeFailure(probe: ProbeResult): string | null {
  if (probe.timedOut) return "subprocess_timeout";
  if (probe.error) return probe.error.code ?? "subprocess_error";
  return probe.code === 0 ? null : `subprocess_exit_${probe.code ?? "unknown"}`;
}

function removalFailure(probe: ProbeResult): string | null {
  // Removing an absent entry is expected before the first registration.
  if (!probe.timedOut && !probe.error && probe.code === 1 &&
      /not found|not configured|no MCP server (?:named|found|with)/i.test(`${probe.stdout}\n${probe.stderr}`)) return null;
  return probeFailure(probe);
}

/** Registers (or re-registers, when an older install was registered) this app with one CLI. */
export async function registerAgentMcp(cli: AgentCliName, deps: AgentMcpDeps = {}): Promise<AgentMcpChange> {
  const { path, exec } = await context(cli, deps);
  if (!path) return { ok: false, code: "AGENT_CLI_MISSING", status: { cli, state: "cli_missing" } };
  const launch = deps.launch ?? currentLaunch();
  if (cli === "grok") {
    try { await writeStableCommand(launch, deps.proxySource); }
    catch (error) {
      return { ok: false, code: "AGENT_MCP_SHIM_FAILED", reason: error instanceof Error ? error.message : "shim_write_failed", status: { cli, state: "check_failed", cliPath: path } };
    }
  }
  if (cli !== "grok" && launch.electron) {
    try { await writeStableCommand(launch, deps.proxySource); }
    catch (error) {
      return { ok: false, code: "AGENT_MCP_SHIM_FAILED", reason: error instanceof Error ? error.message : "shim_write_failed", status: { cli, state: "check_failed", cliPath: path } };
    }
  }
  const removed = await exec(removeArgs(cli));
  const added = await exec(addArgs(cli, launch));
  const addFailure = probeFailure(added);
  if (addFailure) return { ok: false, code: "AGENT_MCP_ADD_FAILED", reason: addFailure, status: await agentMcpStatus(cli, deps) };
  const removeFailure = removalFailure(removed);
  if (removeFailure) return { ok: false, code: "AGENT_MCP_REMOVE_FAILED", reason: removeFailure, status: await agentMcpStatus(cli, deps) };
  if (cli === "codex") {
    const config = deps.codexConfig ?? join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
    try {
      if (!await ensureCodexTimeout(config)) return { ok: false, code: "AGENT_MCP_TIMEOUT_FAILED", reason: "config_unreadable_or_section_missing", status: await agentMcpStatus(cli, deps) };
    } catch (error) {
      return { ok: false, code: "AGENT_MCP_TIMEOUT_FAILED", reason: error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "timeout_write_failed", status: await agentMcpStatus(cli, deps) };
    }
  }
  const status = await agentMcpStatus(cli, deps);
  if (cli === "grok" && status.state !== "registered") return { ok: false, code: "AGENT_MCP_VERIFY_FAILED", reason: status.state, status };
  return { ok: true, status };
}

export async function unregisterAgentMcp(cli: AgentCliName, deps: AgentMcpDeps = {}): Promise<AgentMcpChange> {
  const { path, exec } = await context(cli, deps);
  if (!path) return { ok: false, code: "AGENT_CLI_MISSING", status: { cli, state: "cli_missing" } };
  const removed = await exec(removeArgs(cli));
  const reason = removalFailure(removed);
  if (reason) return { ok: false, code: "AGENT_MCP_REMOVE_FAILED", reason, status: await agentMcpStatus(cli, deps) };
  return { ok: true, status: await agentMcpStatus(cli, deps) };
}
