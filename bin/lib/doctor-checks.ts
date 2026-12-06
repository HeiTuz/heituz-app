import { createServer } from "net";
import { accessSync, constants, existsSync, readFileSync, statSync } from "fs";
import { execFileSync } from "child_process";
import { dirname, isAbsolute, join, resolve } from "path";
import { homedir } from "node:os";
import { locateCli } from "../../lib/userCli/locate.js";
import { userSearchPathSync } from "../../lib/userCli/searchPath.js";
import { config as runtimeConfig } from "../../config.js";
import { isSensitiveConfigKey } from "../../lib/configKeys.js";
import { checkNativeBinding } from "./doctor-runtime.js";

export type DoctorCheckLine = {
  code: string;
  kind: "pass" | "fail" | "warn" | "info";
  text: string;
  lane?: string;
  evidence?: "local" | "local-http" | "remote-auth";
};

function tomlMcpFields(text: string): Record<string, unknown> | null {
  const section = /^\s*\[mcp_servers\.(?:heituz|"heituz"|'heituz')\]\s*(?:#[^\n]*)?\r?$/m.exec(text);
  if (!section) return null;
  const body = text.slice(section.index + section[0].length).split(/^\s*\[/m)[0] ?? "";
  const result: Record<string, unknown> = {};
  for (const key of ["command", "args", "tool_timeout_sec"]) {
    const raw = new RegExp(`^\\s*${key}\\s*=\\s*(\\[[\\s\\S]*?\\]|"(?:(?:\\\\.)|[^"\\\\])*"|'[^']*'|[0-9_]+)\\s*(?:#[^\\n]*)?$`, "m").exec(body)?.[1];
    if (raw === undefined) continue;
    result[key] = raw.startsWith("'") ? raw.slice(1, -1)
      : raw.startsWith("[") ? [...raw.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'/g)].map((match) => match[2] ?? JSON.parse(`"${match[1]}"`))
      : JSON.parse(raw.replace(/(?<=\d)_(?=\d)/g, ""));
  }
  return result;
}

function registrationLine(cli: string, file: string, dirs: readonly string[]): DoctorCheckLine {
  const base = { code: "AGENT_MCP_NOT_REGISTERED", kind: "warn" as const, text: `${cli} MCP heituz: not registered (${file})` };
  if (!existsSync(file)) return base;
  try {
    const text = readFileSync(file, "utf8");
    const json = file.endsWith(".json") ? JSON.parse(text) : null;
    const fields: unknown = json ? json.projects?.[process.cwd()]?.mcpServers?.heituz ?? json.mcpServers?.heituz : tomlMcpFields(text);
    if (!fields) return base;
    if (typeof fields !== "object" || !("command" in fields) || typeof fields.command !== "string") {
      return { code: "AGENT_MCP_COMMAND_MISSING", kind: "warn", text: `${cli} MCP heituz: no stdio command (${file})` };
    }
    const command = fields.command;
    const located = locateCli(command, dirs);
    const commandPath = isAbsolute(command) ? command : command.includes("/") || command.includes("\\")
      ? resolve(process.cwd(), command) : located.kind === "found" ? located.path : undefined;
    const script = "args" in fields && Array.isArray(fields.args) ? fields.args.find((arg: unknown) => typeof arg === "string" && /(?:^|[/\\])imggen2\.(?:js|ts)$/.test(arg)) : undefined;
    const scriptPath = typeof script === "string" ? resolve(process.cwd(), script) : undefined;
    const present = Boolean(commandPath && existsSync(commandPath) && (!scriptPath || existsSync(scriptPath)));
    const shortTimeout = cli === "codex" && (!("tool_timeout_sec" in fields) || typeof fields.tool_timeout_sec === "number" && fields.tool_timeout_sec < 600);
    const timeout = cli === "codex" ? `; tool_timeout_sec=${"tool_timeout_sec" in fields ? fields.tool_timeout_sec : "default (60)"}` : "";
    return { code: !present ? "AGENT_MCP_PATH_MISSING" : shortTimeout ? "AGENT_MCP_TIMEOUT_SHORT" : "AGENT_MCP_REGISTERED", kind: present && !shortTimeout ? "info" : "warn",
      text: `${cli} MCP heituz: command=${JSON.stringify(command)}; path=${JSON.stringify(commandPath ?? null)}; exists=${Boolean(commandPath && existsSync(commandPath))}${scriptPath ? `; script=${JSON.stringify(scriptPath)}; script_exists=${existsSync(scriptPath)}` : ""}${timeout}${shortTimeout ? "; generation may exceed this timeout; review it manually (recommended 600)" : ""} (${file})` };
  } catch (error) {
    return { code: "AGENT_MCP_CONFIG_FAILED", kind: "warn", text: `${cli} MCP heituz: config inspection failed (${error instanceof Error ? error.name : "unknown"}); check ${file}` };
  }
}

/** Read configuration only: never start an agent, register a server, or connect to MCP. */
export function buildAgentMcpDoctorLines(): DoctorCheckLine[] {
  const home = homedir(), dirs = userSearchPathSync({ env: { PATH: process.env.PATH ?? process.env.Path ?? "" } });
  const claude = join(process.env.CLAUDE_CONFIG_DIR ?? home, ".claude.json");
  const project = join(process.cwd(), ".mcp.json");
  const configs = [
    ["claude", [claude, project]],
    ["codex", [join(process.env.CODEX_HOME ?? join(home, ".codex"), "config.toml")]],
    ["grok", []],
  ] as const;
  return configs.flatMap(([cli, files]) => {
    const found = locateCli(cli, dirs);
    if (found.kind === "none") return cli === "grok"
      ? [{ code: "AGENT_CLI_MISSING", kind: "info", text: "grok MCP heituz: CLI not installed" }] : [];
    if (found.kind === "not_executable") return [{ code: "AGENT_CLI_NOT_EXECUTABLE", kind: "warn", text: `${cli} MCP heituz: CLI not executable (${found.reason})` }];
    // The Grok CLI keeps its own files; the product never names them, so only its own command can say what is registered.
    if (!files.length) return [{ code: "AGENT_MCP_UNINSPECTED", kind: "info", text: `${cli} MCP heituz: registration not inspected; run '${cli} mcp list'` }];
    const lines = files.map((file) => registrationLine(cli, file, dirs));
    const configured = lines.filter((line) => line.code !== "AGENT_MCP_NOT_REGISTERED");
    return configured.length ? configured : lines.slice(0, 1);
  });
}

function hasSensitiveValue(value: unknown, path = ""): boolean {
  if (!value || typeof value !== "object") return false;
  for (const [key, nested] of Object.entries(value)) {
    const nextPath = path ? `${path}.${key}` : key;
    if (isSensitiveConfigKey(nextPath) && nested) return true;
    if (hasSensitiveValue(nested, nextPath)) return true;
  }
  return false;
}

async function probePort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}


function probeNpmVersion(): DoctorCheckLine {
  try {
    const raw = execFileSync("npm", ["-v"], { encoding: "utf8", timeout: 4000 }).trim();
    const major = Number.parseInt(raw.split(".")[0] || "", 10);
    if (Number.isFinite(major) && major >= 9) return { code: "NPM_READY", kind: "pass", text: `npm ${raw} (>= 9)` };
    return { code: "NPM_OLD", kind: "warn", text: `npm ${raw} (recommend >= 9)` };
  } catch {
    return { code: "NPM_MISSING", kind: "warn", text: "npm not found on PATH" };
  }
}

function probeDbPathWritable(dbPath: string): DoctorCheckLine {
  try {
    accessSync(dirname(dbPath), constants.W_OK);
    return { code: "DB_PARENT_WRITABLE", kind: "pass", text: `dbPath writable: ${dbPath}` };
  } catch {
    return { code: "DB_PARENT_UNWRITABLE", kind: "fail", text: `dbPath not writable: ${dbPath}` };
  }
}

function configPermissionLine(configFile: string, fileConfig: unknown): DoctorCheckLine | null {
  if (process.platform === "win32" || !existsSync(configFile) || !hasSensitiveValue(fileConfig)) {
    return null;
  }
  const mode = statSync(configFile).mode;
  if ((mode & 0o077) === 0) return null;
  return {
    code: "CONFIG_PERMISSIONS",
    kind: "warn",
    text: `${configFile} is readable by group/other; consider chmod 600`,
  };
}

export async function buildHardeningDoctorLines({
  root,
  configFile,
  fileConfig,
  includeInstallationChecks = true,
}: {
  root: string;
  configFile: string;
  fileConfig: unknown;
  includeInstallationChecks?: boolean;
}): Promise<DoctorCheckLine[]> {
  const lines: DoctorCheckLine[] = [];
  const portAvailable = await probePort(runtimeConfig.server.host, runtimeConfig.server.port);
  lines.push({
    code: portAvailable ? "PORT_AVAILABLE" : "PORT_IN_USE",
    kind: "info",
    text: `Preferred backend port ${runtimeConfig.server.port}: ${portAvailable ? "available" : "in use"}`,
  });

  if (includeInstallationChecks) lines.push(checkNativeBinding(root));
  lines.push(probeNpmVersion());
  lines.push(probeDbPathWritable(runtimeConfig.storage.dbPath));

  const perm = configPermissionLine(configFile, fileConfig);
  if (perm) lines.push(perm);
  return lines;
}
