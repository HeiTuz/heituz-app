// ChatGPT session detection across platforms, and the user's own Codex CLI as a hint.
// References:
// - HeiTuz keeps its own ChatGPT session (lib/chatgptAuth.ts); image generation calls the Codex backend with it directly
//   (lib/codexBackend) and never runs a CLI.
// - The Codex CLI's own files (~/.codex/auth.json and relatives) are not looked at here. They count only as a fallback session when
//   the developer switch IMGGEN2_USE_CODEX_CLI_SESSION=1 is on, and lib/chatgptAuth.ts alone decides that.
// - Auth may live in OS keyring instead of a file (file absence ≠ unauth).
// - The Codex CLI is the one the user installed (lib/userCli). The app ships none and never runs a bundled copy.
import { execFileSync, type ExecFileSyncOptions } from "node:child_process";
import { delimiter } from "node:path";

import { errInfo } from "./errInfo.js";
import { locateCli, userSearchPathSync, type LocateOptions } from "./userCli/index.js";
import { chatgptAuthFilePath, resolveChatgptSessionFile } from "./chatgptAuth.js";

type CodexProbeOptions = {
  platform?: NodeJS.Platform;
  /** Directories to look in (tests); otherwise the user's search path. */
  dirs?: readonly string[];
  locate?: LocateOptions;
  execFileSyncImpl?: ExecFileSyncLike;
};

type ExecFileSyncLike = (
  file: string,
  args: readonly string[],
  options: ExecFileSyncOptions,
) => unknown;

export const CODEX_FILE_AUTH_CONFIG = 'cli_auth_credentials_store="file"';

export function codexFileLoginArgs(options: { deviceAuth?: boolean } = {}) {
  return [
    "login",
    ...(options.deviceAuth ? ["--device-auth"] : []),
    "-c",
    CODEX_FILE_AUTH_CONFIG,
  ];
}

export function codexAuthPaths() {
  return { imggen2: chatgptAuthFilePath() };
}

function commandErrorText(error: unknown) {
  if (!error || typeof error !== "object") return String(error || "");
  const value = error as { message?: unknown; stdout?: unknown; stderr?: unknown };
  return [value.message, value.stdout, value.stderr]
    .map((part) => Buffer.isBuffer(part) ? part.toString("utf8") : typeof part === "string" ? part : "")
    .filter(Boolean)
    .join("\n");
}

// Non-invasive probe: `codex login status` returns 0 when authed (file OR keyring).
// "error" means the wrapper was found but failed before reporting auth state.
function probeCodex(
  command: string,
  args: string[],
  timeoutMs: number,
  execFileSyncImpl: ExecFileSyncLike,
  shell = false,
  searchPath?: string,
) {
  try {
    execFileSyncImpl(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      windowsHide: true,
      shell,
      // A CLI that is a script (npm's shim) finds its interpreter on the user's PATH, not on the one a GUI launch inherited.
      ...(searchPath ? { env: { ...process.env, PATH: searchPath } } : {}),
    });
    return "authed" as const;
  } catch (e) {
    const err = errInfo(e);
    if (err.code === "ENOENT") return "missing" as const;
    if (typeof err.status === "number" && /not logged in/i.test(commandErrorText(e))) {
      return "unauthed" as const;
    }
    return "error" as const;
  }
}

/** `codex login status` of the Codex CLI the user installed: "missing" when there is none, "error" when it is there but cannot answer. */
export function codexLoginStatus(timeoutMs = 2000, options: CodexProbeOptions = {}) {
  const platform = options.platform || process.platform;
  const execFileSyncImpl = options.execFileSyncImpl || execFileSync as ExecFileSyncLike;
  const dirs = options.dirs ?? userSearchPathSync({ platform });
  const located = locateCli("codex", dirs, { platform, ...options.locate });
  if (located.kind === "none") return "missing" as const;
  if (located.kind === "not_executable") return "error" as const;
  return probeCodex(located.path, ["login", "status"], timeoutMs, execFileSyncImpl, platform === "win32" && /\.cmd$/i.test(located.path), dirs.join(delimiter));
}

/**
 * Which file the GPT OAuth proxy will read. HeiTuz's own store (lib/chatgptAuth.ts, written by
 * `heituz login`) wins over Codex CLI files so the two never rotate one refresh token.
 * The `codex login status` probe only runs when no file exists (keyring-only detection),
 * because it spawns the Codex CLI synchronously.
 */
export function detectCodexAuth(options: { probe?: boolean } = {}) {
  const files = codexAuthPaths();
  // Same validated choice as status and quota (lib/chatgptAuth.ts): a malformed or
  // token-less file must not win just because it exists.
  const proxyAuthFile = resolveChatgptSessionFile()?.path ?? null;
  const shouldProbe = options.probe ?? proxyAuthFile === null;
  const probe = shouldProbe ? codexLoginStatus() : "skipped" as const;
  const authed = probe === "authed" || proxyAuthFile !== null;
  return {
    authed,
    proxyReady: proxyAuthFile !== null,
    proxyAuthFile,
    probe,
    files,
    platform: process.platform,
  };
}
