/**
 * What state a user-installed agent CLI is in, for the settings screen and the MPW notices.
 *
 * Each state is a different instruction for the user, so they are kept apart:
 *   not_installed        no such CLI anywhere on the user's search path: install it
 *   not_executable       a file is there but cannot run (no execute bit, unsafe location, spawn failure): fix the install
 *   unsupported_version  it runs, but its version is outside the range this app was checked with: update it
 *   not_logged_in        it runs and is supported, but its own login check says no: sign in
 *   ready                all of the above pass
 *   check_failed         a probe timed out or answered in a shape we cannot read: try again
 *
 * Only the CLI's own official commands are run (`--version`, `codex login status`,
 * `claude auth status --json`), never a credential file read. The environment handed to the probe is
 * the user's search path, HOME and the two variables that say where the CLI keeps its login (CODEX_HOME, CLAUDE_CONFIG_DIR), and
 * nothing else of ours: no tokens, no inherited secrets.
 *
 * For `claude` the settings screen judges the same file the MPW Claude engine would run (./claudeStore): when no path was named
 * and the search path has no native build (none, a refused one, or a wrapper script), the newest usable build in the native
 * installer's store is the one probed, instead of the wrapper or "not installed".
 *
 * MUST stay a leaf module apart from ./locate, ./searchPath, ./versions and ./claudeStore.
 */
import { execFile, type ExecFileOptions } from "node:child_process";
import { basename, delimiter, dirname } from "node:path";
import { homedir, tmpdir } from "node:os";
import { claudeStoreBuild, storeReplacesSearch } from "./claudeStore.js";
import { locateCli, type Located, type LocateOptions } from "./locate.js";
import { userSearchPath, userSearchPathSync, type SearchPathDeps } from "./searchPath.js";
import { compareVersions, parseVersion, SUPPORTED_VERSIONS, versionSupported, type UserCliName } from "./versions.js";

export { compareVersions, parseVersion, SUPPORTED_VERSIONS, versionSupported };
export type { UserCliName };
export type UserCliState = "ready" | "not_installed" | "not_executable" | "not_logged_in" | "unsupported_version" | "check_failed";

export interface UserCliStatus {
  readonly cli: UserCliName;
  readonly state: UserCliState;
  readonly path?: string;
  readonly version?: string;
  /** The oldest version this app was checked with, shown with an `unsupported_version` verdict. */
  readonly minVersion: string;
  /** A short machine-readable cause behind a non-ready verdict (never CLI output). */
  readonly reason?: string;
}

export interface ProbeResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: NodeJS.ErrnoException;
  readonly timedOut: boolean;
}

export type ProbeRunner = (file: string, args: readonly string[], options: ExecFileOptions) => Promise<ProbeResult>;

export interface DetectDeps {
  readonly run?: ProbeRunner;
  readonly dirs?: readonly string[];
  readonly locate?: LocateOptions;
  readonly search?: SearchPathDeps & { refresh?: boolean };
  readonly timeoutMs?: number;
  /** A path the user named outright (an environment override); tried before the search path. */
  readonly explicitPath?: string;
  /** The home directory whose native-installer store `claude` may be found in; defaults to `search.home`, then the user's home (tests). */
  readonly home?: string;
}

const PROBE_TIMEOUT_MS = 8000;
const PROBE_OUTPUT_MAX = 64 * 1024;

export const runProbe: ProbeRunner = (file, args, options) => new Promise((resolve) => {
  execFile(file, [...args], { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
    const failure = error as (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | null;
    const code = failure ? (typeof failure.code === "number" ? failure.code : null) : 0;
    resolve({
      code, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""),
      ...(failure && typeof failure.code === "string" ? { error: failure } : {}),
      timedOut: Boolean(failure?.killed && failure.signal),
    });
  });
});

function probeEnv(dirs: readonly string[]): NodeJS.ProcessEnv {
  // CODEX_HOME and CLAUDE_CONFIG_DIR say where the user's own CLI keeps its login: without them a user who moved it would be shown "not logged in".
  const where = Object.fromEntries(["CODEX_HOME", "CLAUDE_CONFIG_DIR"].flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])));
  return { HOME: homedir(), PATH: dirs.join(delimiter), TMPDIR: tmpdir(), LANG: process.env.LANG ?? "en_US.UTF-8", NO_COLOR: "1", ...where };
}

function loginProbe(cli: UserCliName): readonly string[] {
  return cli === "codex" ? ["login", "status"] : ["auth", "status", "--json"];
}

/** Whether the CLI says it is signed in, from its own answer to the login probe. */
export function loginVerdict(cli: UserCliName, probe: ProbeResult): "yes" | "no" | "unknown" {
  if (cli === "codex") {
    if (probe.code === 0) return "yes";
    return /not logged in/i.test(`${probe.stdout}\n${probe.stderr}`) ? "no" : "unknown";
  }
  try {
    const view = JSON.parse(probe.stdout) as { loggedIn?: unknown; authMethod?: unknown };
    if (view.loggedIn === true) return view.authMethod === "claude.ai" ? "yes" : "no";
    return view.loggedIn === false ? "no" : "unknown";
  } catch { return "unknown"; }
}

type Base = { cli: UserCliName; minVersion: string };
const status = (base: Base, state: UserCliState, extra: Partial<UserCliStatus> = {}): UserCliStatus => ({ ...base, state, ...extra });

/** The store build the MPW Claude engine would pick for this search result (lib/mpw/claude-cli.ts), or null when the search result stands. */
function claudeStoreFallback(first: Located, deps: DetectDeps): string | null {
  const platform = deps.locate?.platform ?? process.platform;
  if (!storeReplacesSearch(first, platform)) return null;
  return claudeStoreBuild(deps.home ?? deps.search?.home ?? homedir(), platform, { platform, ...deps.locate });
}

/** The cheap search first (process PATH and the usual install directories); the login shell is asked only when that finds nothing. */
async function findCli(cli: UserCliName, deps: DetectDeps): Promise<{ found: Located; dirs: readonly string[] }> {
  if (deps.explicitPath) {
    return { found: locateCli(basename(deps.explicitPath), [dirname(deps.explicitPath)], deps.locate), dirs: deps.dirs ?? userSearchPathSync(deps.search) };
  }
  const quick = deps.dirs ?? userSearchPathSync(deps.search);
  const first = locateCli(cli, quick, deps.locate);
  const stored = cli === "claude" ? claudeStoreFallback(first, deps) : null;
  if (stored) return { found: { kind: "found", path: stored, real: stored }, dirs: quick };
  if (first.kind !== "none" || deps.dirs) return { found: first, dirs: quick };
  const full = await userSearchPath(deps.search);
  return { found: locateCli(cli, full, deps.locate), dirs: full };
}

export async function detectUserCli(cli: UserCliName, deps: DetectDeps = {}): Promise<UserCliStatus> {
  const base: Base = { cli, minVersion: SUPPORTED_VERSIONS[cli].min };
  const { found, dirs } = await findCli(cli, deps);
  if (found.kind === "none") return status(base, "not_installed", found.skippedBundled ? { reason: "only_bundled_copy" } : {});
  if (found.kind === "not_executable") return status(base, "not_executable", { path: found.path, reason: found.reason });
  const run = deps.run ?? runProbe;
  const options: ExecFileOptions = { timeout: deps.timeoutMs ?? PROBE_TIMEOUT_MS, maxBuffer: PROBE_OUTPUT_MAX, windowsHide: true, killSignal: "SIGKILL", cwd: tmpdir(), env: probeEnv(dirs) };
  const here = { path: found.path };
  const versionProbe = await run(found.path, ["--version"], options);
  if (versionProbe.timedOut) return status(base, "check_failed", { ...here, reason: "version_timeout" });
  if (versionProbe.error || versionProbe.code !== 0) return status(base, "not_executable", { ...here, reason: "version_failed" });
  const version = parseVersion(versionProbe.stdout || versionProbe.stderr);
  if (!version) return status(base, "check_failed", { ...here, reason: "version_unreadable" });
  if (!versionSupported(cli, version)) {
    // Older than the floor: update it. At or above the floor yet refused: newer than the range this app was checked with.
    return status(base, "unsupported_version", { ...here, version, reason: compareVersions(version, base.minVersion) >= 0 ? "newer_than_checked" : "older_than_supported" });
  }
  const login = await run(found.path, loginProbe(cli), options);
  if (login.timedOut) return status(base, "check_failed", { ...here, version, reason: "login_timeout" });
  const verdict = loginVerdict(cli, login);
  if (verdict === "yes") return status(base, "ready", { ...here, version });
  return verdict === "no" ? status(base, "not_logged_in", { ...here, version }) : status(base, "check_failed", { ...here, version, reason: "login_unreadable" });
}
