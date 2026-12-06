/**
 * The directories in which a CLI the user installed (Codex, Claude Code) can be found.
 *
 * A packaged desktop app started from the Dock or Finder gets the system's default PATH
 * (/usr/bin:/bin:...), not the one the user's shell builds from its profile, so a CLI under
 * ~/.local/bin, Homebrew, nvm or npm-global is invisible to it. The search path is therefore
 * the process PATH, the PATH a login shell builds, and a short list of well-known install
 * directories, in that order and without duplicates.
 *
 * Asking the shell is the only way to learn the user's PATH, and it runs the user's own
 * startup files, so it is fenced: one shell from /etc/shells' usual names at an absolute path,
 * a fixed command that prints the PATH between two markers, a minimal environment, no stdin,
 * a hard timeout and an output cap. Anything that is not an absolute directory is dropped. The
 * answer is cached for the life of the process (`refresh` asks again).
 *
 * MUST stay a leaf module: only node built-ins.
 */
import { execFile, type ExecFileOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";

const MARK_START = "__IMGGEN2_PATH_START__";
const MARK_END = "__IMGGEN2_PATH_END__";
const SHELL_TIMEOUT_MS = 4000;
const SHELL_OUTPUT_MAX = 64 * 1024;
const KNOWN_SHELLS = new Set(["zsh", "bash", "sh", "dash", "ksh", "fish"]);

/** How the login shell is run; a test replaces it so no shell starts. */
export type ShellRunner = (file: string, args: readonly string[], options: ExecFileOptions) => Promise<string>;

export interface SearchPathDeps {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly runShell?: ShellRunner;
  /** Overrides the shell the user is running (otherwise $SHELL, then the account's login shell). */
  readonly shell?: string;
  /** Replaces the well-known install directories (tests keep the host's own installs out of the search). */
  readonly knownDirs?: readonly string[];
}

const runShellDefault: ShellRunner = (file, args, options) => new Promise((resolve) => {
  // Never rejects: a shell that fails, hangs or prints too much is "no extra directories".
  execFile(file, [...args], { ...options, encoding: "utf8" }, (error, stdout) => resolve(error ? "" : String(stdout)));
});

/** Absolute, deduplicated directory names from a PATH-shaped string, in order. */
export function parsePathList(raw: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  const sep = platform === "win32" ? ";" : ":";
  const seen = new Set<string>();
  for (const entry of (raw ?? "").split(sep)) {
    const dir = entry.trim();
    if (dir && isAbsolute(dir) && !dir.includes("\0")) seen.add(dir);
  }
  return [...seen];
}

/** Install locations the CLIs' own installers and the usual package managers use. */
export function wellKnownDirs(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === "win32") {
    return [env.APPDATA ? join(env.APPDATA, "npm") : "", join(home, ".local", "bin")].filter((dir) => dir && isAbsolute(dir));
  }
  return [
    join(home, ".local", "bin"), join(home, ".claude", "local"), join(home, ".npm-global", "bin"),
    join(home, ".bun", "bin"), join(home, ".volta", "bin"), "/opt/homebrew/bin", "/usr/local/bin",
  ];
}

function loginShellOf(deps: SearchPathDeps, env: NodeJS.ProcessEnv): string | null {
  let candidate = deps.shell ?? env.SHELL;
  if (!candidate) {
    try { candidate = userInfo().shell ?? undefined; } catch { candidate = undefined; }
  }
  if (!candidate || !isAbsolute(candidate) || !KNOWN_SHELLS.has(basename(candidate)) || !existsSync(candidate)) return null;
  return candidate;
}

function shellCommand(shell: string): string {
  const printPath = basename(shell) === "fish" ? "(string join : $PATH)" : '"$PATH"';
  return `printf '%s' '${MARK_START}'; printf '%s' ${printPath}; printf '%s' '${MARK_END}'`;
}

/** The PATH a login shell builds, or no directories when it cannot be learned. */
export async function readLoginShellPath(deps: SearchPathDeps = {}): Promise<string[]> {
  const platform = deps.platform ?? process.platform;
  if (platform === "win32") return [];
  const env = deps.env ?? process.env;
  const shell = loginShellOf(deps, env);
  if (!shell) return [];
  const home = deps.home ?? homedir();
  let out: string;
  try {
    out = await (deps.runShell ?? runShellDefault)(shell, ["-ilc", shellCommand(shell)], {
      timeout: SHELL_TIMEOUT_MS, maxBuffer: SHELL_OUTPUT_MAX, windowsHide: true, killSignal: "SIGKILL",
      env: { HOME: home, USER: env.USER ?? "", LOGNAME: env.LOGNAME ?? env.USER ?? "", SHELL: shell, TERM: "dumb", LANG: env.LANG ?? "en_US.UTF-8", PATH: env.PATH ?? "/usr/bin:/bin" },
    });
  } catch {
    // A shell that cannot even be started (a sandbox, a missing binary) leaves the PATH as the process has it.
    return [];
  }
  const start = out.lastIndexOf(MARK_START), end = out.lastIndexOf(MARK_END);
  return start >= 0 && end > start ? parsePathList(out.slice(start + MARK_START.length, end), platform) : [];
}

function merge(lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())];
}

let loginShellDirs: string[] | null = null;
let loginShellPending: Promise<string[]> | null = null;

/** Starts learning the login shell's PATH in the background; a later `userSearchPath*` call uses the answer. */
export function warmUserSearchPath(deps: SearchPathDeps = {}): Promise<string[]> {
  loginShellPending ??= readLoginShellPath(deps).then((dirs) => { loginShellDirs = dirs; return dirs; });
  return loginShellPending;
}

/** The directories to search, learning the login shell's PATH first (once; `refresh` asks again). */
export async function userSearchPath(deps: SearchPathDeps & { refresh?: boolean } = {}): Promise<string[]> {
  if (deps.refresh) { loginShellDirs = null; loginShellPending = null; }
  await warmUserSearchPath(deps);
  return userSearchPathSync(deps);
}

/** The same list without waiting: the login shell's PATH only counts once `warmUserSearchPath` has finished. */
export function userSearchPathSync(deps: SearchPathDeps = {}): string[] {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  return merge([
    parsePathList(env.PATH ?? env.Path, platform), loginShellDirs ?? [], deps.knownDirs ?? wellKnownDirs(deps.home ?? homedir(), platform, env),
  ]);
}

/** Test seam: forget the cached login-shell answer. */
export function resetUserSearchPathForTests(): void {
  loginShellDirs = null;
  loginShellPending = null;
}
