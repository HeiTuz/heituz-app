import { randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpLaunch } from "./agentMcp.js";

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_PROXY_SOURCE = join(PACKAGE_ROOT, "desktop", "mcp-proxy");

export interface McpProxyInstallOptions { readonly sourceDir?: string }

/** Where the stable wrapper launches the proxy from: fixed under the config dir, never inside the bundle. */
export function mcpProxyLaunchPath(configDir: string): string {
  return join(configDir, "mcp", "proxy", "proxy.mjs");
}

/**
 * Installs the resident MCP proxy beside the app's config: the proxy
 * runtime scripts under mcp/proxy/ and the launch record at mcp/launch.json, which the wrapper and the app's
 * resume step read back. Everything is owner-only and the record is written through a temporary file so a
 * crashed install never leaves a half record behind. Returns the app id the proxy is bound to, or null when
 * this is not an Electron install (a development run registers nothing and updates nothing).
 */
export async function installMcpProxy(configDir: string, launch: McpLaunch, options: McpProxyInstallOptions = {}): Promise<{ appId: string } | null> {
  if (!launch.electron) return null;
  const sourceDir = options.sourceDir ?? DEFAULT_PROXY_SOURCE;
  const names = (await readdir(sourceDir)).filter((name) => name.endsWith(".mjs")).sort();
  if (names.length === 0) throw new Error(`no proxy scripts found in ${sourceDir}`);
  const appId = resolve(launch.exe, "..", "..", "..");
  const mcpDir = join(configDir, "mcp");
  const proxyDir = join(mcpDir, "proxy");
  await mkdir(proxyDir, { recursive: true });
  await chmod(mcpDir, 0o700);
  await chmod(proxyDir, 0o700);
  for (const name of names) {
    const target = join(proxyDir, name);
    await copyFile(join(sourceDir, name), target);
    await chmod(target, 0o600);
  }
  const record = { v: 1, appId, exe: launch.exe, cli: launch.cli, electron: launch.electron, writtenAt: new Date().toISOString() };
  const launchJson = join(mcpDir, "launch.json");
  const temporary = `${launchJson}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(record, null, "  ")}\n`, { mode: 0o600 });
  await rename(temporary, launchJson);
  await chmod(launchJson, 0o600);
  return { appId };
}
