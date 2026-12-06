/**
 * HeiTuz's own xAI (Grok) session file.
 *
 * The session lives in `<config dir>/grok-auth.json`, next to the ChatGPT session (lib/chatgptAuth.ts), and nothing else reads or
 * writes it. It is deliberately NOT shared with any other program's login: two clients that rotate the same refresh token log each
 * other out, and "disconnect" would sign the other program out too. A login a user made in another tool is therefore not found here;
 * they log in once inside HeiTuz (or with `heituz grok login`).
 *
 * The file on disk is the single source of truth. There is deliberately no in-memory credential cache: the CLI and the server are
 * separate processes that can both refresh this file, and a cache would serve a token that was already rotated away.
 *
 * MUST stay a leaf module: only node:fs, node:crypto, node:path, lib/appPaths.ts and lib/chatgptAuth.ts (for the config dir). No config, routes,
 * adapters, or logger.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { XAI_SESSION_FILENAME as AUTH_FILENAME } from "./appPaths.js";
import { imggen2ConfigDir } from "./chatgptAuth.js";
import { CredentialFilePermissionsError, secureCredentialFile } from "./credentialFileMode.js";

/** On-disk shape of the Grok session. Unknown keys survive a round-trip. */
export interface GrokCredentials {
  accessToken: string;
  refreshToken?: string;
  /** epoch ms, RAW: the skew is subtracted at comparison time, never stored (D8). */
  expiresAt?: number;
  tokenEndpoint?: string;
  email?: string;
  idToken?: string;
  accountId?: string;
}

export function grokAuthFilePath(configDir: string = imggen2ConfigDir()): string {
  return join(configDir, AUTH_FILENAME);
}

/** 권한 보정 실패는 오류로 전달하고, 없거나 잘못된 파일은 미연결로 처리한다. */
export function loadGrokCredentials(configDir?: string): GrokCredentials | null {
  try {
    secureCredentialFile(grokAuthFilePath(configDir));
    const parsed: unknown = JSON.parse(readFileSync(grokAuthFilePath(configDir), "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.accessToken !== "string" || record.accessToken.length === 0) return null;
    return record as unknown as GrokCredentials;
  } catch (error) {
    if (error instanceof CredentialFilePermissionsError) throw error;
    return null;
  }
}

/**
 * Atomic 0600 write (tmp + rename). A missing directory is created 0700; an existing one keeps its mode, because the config dir is
 * the user's chosen folder (it also holds the database and config.json) and a credential write must not re-permission all of it.
 */
function writeAtomic(target: string, data: unknown): void {
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${AUTH_FILENAME}.tmp-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function saveGrokCredentials(creds: GrokCredentials, configDir?: string): void {
  writeAtomic(grokAuthFilePath(configDir), creds);
}

/** Explicit logout only. A refresh failure must never delete the file. */
export function clearGrokCredentials(configDir?: string): void {
  rmSync(grokAuthFilePath(configDir), { force: true });
}
