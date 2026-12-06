/**
 * User-installed agent CLIs (Codex, Claude Code): where they are and whether they can be used.
 * See ./status.ts for the states and ./searchPath.ts for how a GUI-launched app finds them.
 */
import { detectUserCli, type DetectDeps, type UserCliName, type UserCliStatus } from "./status.js";

export { detectUserCli, SUPPORTED_VERSIONS, versionSupported, parseVersion, compareVersions } from "./status.js";
export type { UserCliName, UserCliState, UserCliStatus, DetectDeps, ProbeRunner, ProbeResult } from "./status.js";
export { claudeStoreBuild, claudeVersionsDir, isNativeBuild, storeReplacesSearch } from "./claudeStore.js";
export { locateCli, defaultAppRoots } from "./locate.js";
export type { Located, NotExecutableReason, LocateOptions } from "./locate.js";
export { userSearchPath, userSearchPathSync, warmUserSearchPath, readLoginShellPath, parsePathList, resetUserSearchPathForTests } from "./searchPath.js";

export const USER_CLI_NAMES: readonly UserCliName[] = ["codex", "claude"];

/** An environment variable can name the executable outright (an install the search path cannot see). */
export const USER_CLI_ENV: Record<UserCliName, string> = { codex: "IMGGEN2_CODEX_CLI", claude: "IMGGEN2_MPW_CLAUDE_CLI" };

const STATUS_TTL_MS = 15_000;
let cache: { at: number; statuses: UserCliStatus[] } | null = null;
/** The probes in flight: a second ask (a double click, two windows) shares them instead of starting the CLIs again. */
let inflight: Promise<UserCliStatus[]> | null = null;

export function explicitCliPath(cli: UserCliName, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[USER_CLI_ENV[cli]];
  return value && value.trim() ? value.trim() : undefined;
}

/**
 * Every CLI's status. The login probes start processes, so the answer is kept for a few seconds and
 * the settings screen's polling costs one round of probes, not one per request; `refresh` asks again.
 */
export async function userCliStatuses(options: { refresh?: boolean; now?: () => number; deps?: DetectDeps } = {}): Promise<UserCliStatus[]> {
  const now = (options.now ?? Date.now)();
  if (!options.refresh && cache && now - cache.at < STATUS_TTL_MS) return cache.statuses;
  if (inflight) return inflight;
  inflight = Promise.all(USER_CLI_NAMES.map((cli) => {
    const explicitPath = explicitCliPath(cli);
    return detectUserCli(cli, { ...(explicitPath ? { explicitPath } : {}), ...options.deps, search: { ...(options.refresh ? { refresh: true } : {}), ...options.deps?.search } });
  })).then((statuses) => { cache = { at: now, statuses }; return statuses; }).finally(() => { inflight = null; });
  return inflight;
}

export function resetUserCliStatusesForTests(): void {
  cache = null;
  inflight = null;
}
