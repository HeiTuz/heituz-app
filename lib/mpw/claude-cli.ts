import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { claudeStoreBuild, explicitCliPath, locateCli, parseVersion, storeReplacesSearch, userSearchPathSync, versionSupported } from "../userCli/index.js";
import type { LocateOptions } from "../userCli/locate.js";
import type { SearchPathDeps } from "../userCli/searchPath.js";

/** `claude --version` of the file at `real`; the stdout text, or null when it did not answer. */
export type ClaudeVersionReader = (real: string) => string | null;

export interface ClaudeCliDeps {
  /** How a Linux build is asked its version (tests). */
  readonly readVersion?: ClaudeVersionReader;
  /** The user and app trees the location rules use (tests). */
  readonly locate?: LocateOptions;
  /** The clock a failed `--version` is retried by (tests). */
  readonly now?: () => number;
  /** The home directory whose native-installer store is searched when the search path has no native build (tests). */
  readonly home?: string;
}

const VERSION_TIMEOUT_MS = 5000;
const VERSION_OUTPUT_MAX = 4096;

/**
 * The official CLI's own `--version`, run the way the account check runs it (lib/mpw/claude-readiness.ts): no shell, a temporary
 * working directory, only HOME, a system PATH and LANG in its environment, a time limit and a cap on what it may print.
 */
const runVersion: ClaudeVersionReader = (real) => {
  try {
    return execFileSync(real, ["--version"], {
      shell: false, cwd: tmpdir(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: VERSION_TIMEOUT_MS, killSignal: "SIGKILL",
      maxBuffer: VERSION_OUTPUT_MAX, env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8", NO_COLOR: "1" },
    });
  } catch { return null; }
};

/** How long a `--version` that did not answer (timed out, printed too much, failed to start) waits before it is asked again. */
const NO_ANSWER_RETRY_MS = 60_000;

/**
 * One answer per binary: the version of a file that has not changed is not asked again on every MPW call. A call that gave no
 * answer is kept only briefly (a slow first start must not hide Claude until the server restarts, nor block every MPW call).
 */
const versionCache = new Map<string, { version: string | null; until: number }>();

/** The version in an answer from the official CLI ("2.1.300 (Claude Code)"); another program's version number is not taken. */
function claudeCodeVersion(text: string): string | null {
  return /\bClaude Code\b/.test(text) ? parseVersion(text) : null;
}

function linuxVersion(real: string, readVersion: ClaudeVersionReader, now: () => number): string | null {
  const named = /^(\d+\.\d+\.\d+)$/.exec(basename(real))?.[1];
  if (named) return named;
  const stats = statSync(real);
  const key = `${real}\0${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  const cached = versionCache.get(key);
  if (cached && cached.until > now()) return cached.version;
  const answer = readVersion(real);
  const version = answer === null ? null : claudeCodeVersion(answer);
  versionCache.set(key, { version, until: answer === null ? now() + NO_ANSWER_RETRY_MS : Number.POSITIVE_INFINITY });
  return version;
}

export function resetClaudeVersionCacheForTests(): void {
  versionCache.clear();
}

/** The accepted file for a native build found on the search path or named outright, or null when its version is not supported. */
function acceptedNative(real: string, platform: NodeJS.Platform, deps: ClaudeCliDeps): string | null {
  if (platform === "darwin") {
    const version = /^(\d+\.\d+\.\d+)$/.exec(basename(real))?.[1];
    return version && versionSupported("claude", version) ? real : null;
  }
  const version = linuxVersion(real, deps.readVersion ?? runVersion, deps.now ?? Date.now);
  return version && versionSupported("claude", version) ? real : null;
}

/**
 * The Claude Code executable the MPW Claude engine may run, or null.
 *
 * It is the one the user installed: the path named by IMGGEN2_MPW_CLAUDE_CLI, otherwise the first `claude` on the user's
 * search path (lib/userCli: the process PATH, the PATH a login shell builds, the usual install directories). That search
 * already refuses a copy this app ships, a file without its execute bit, and one another user could swap (writable by its
 * group or anyone, owned by someone other than the user or root, or in a directory anyone can write to). Only native builds
 * are accepted, so an npm shim or a script placed on the path is never run as "claude", and the version has to be in the
 * supported range:
 *   macOS  a 64-bit Mach-O whose real file is named after its version; nothing is run to decide.
 *   Linux  a 64-bit ELF executable. The native installer names the real file after its version and that name is used; an
 *          install whose real file is just `claude` is asked `claude --version` (the same call lib/userCli makes for the
 *          settings screen) once per file, and only after every check above has passed; the answer has to name Claude Code.
 * When no path is named and the search path has no `claude` that is a native build (none at all, one that is refused, or a
 * wrapper script that starts the newest installed build), the native installer's own store is used instead
 * (claudeStoreBuild in lib/userCli/claudeStore.ts, the same pick the settings screen's status probes). A native build on the
 * search path whose version is outside the range is not replaced by the store: that is an install to update. Other platforms
 * are not supported.
 */
export function findClaudeCli(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, search: SearchPathDeps = {}, deps: ClaudeCliDeps = {}): string | null {
  if (platform !== "darwin" && platform !== "linux") return null;
  const explicit = explicitCliPath("claude", env);
  const locate: LocateOptions = { platform, ...deps.locate };
  const found = explicit ? locateCli(basename(explicit), [dirname(explicit)], locate) : locateCli("claude", userSearchPathSync({ ...search, env }), locate);
  // The same rule the settings screen's status uses (storeReplacesSearch): a native build on the search path stands, anything else lets the store in.
  if (found.kind === "found" && !storeReplacesSearch(found, platform)) return acceptedNative(found.real, platform, deps);
  return explicit ? null : claudeStoreBuild(deps.home ?? homedir(), platform, locate);
}
