/**
 * ChatGPT session for direct calls to the Codex backend (chatgpt.com/backend-api/codex).
 *
 * The session file is the source of truth: `heituz gpt login`, the web login, or Codex CLI can
 * rotate or replace it at any time, and ChatGPT refresh tokens rotate on use. So:
 *   - every request re-reads the file;
 *   - a near-expiry token and an upstream 401 share ONE serialized refresh;
 *   - compare-before-write: a login that replaced the file during a refresh wins;
 *   - the write-back is atomic, keeps unknown keys, and stays mode 0600.
 * This is the contract the former openai-oauth proxy carried as the HeiTuz patch.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { CredentialFilePermissionsError, secureCredentialFile } from "../credentialFileMode.js";
import {
  CHATGPT_OAUTH_CLIENT_ID,
  CHATGPT_TOKEN_URL,
  chatgptSessionCandidates,
  decodeJwtPayload,
  extractChatgptAccountId,
  jwtExpiryMs,
} from "../chatgptAuth.js";

const EXPIRY_SKEW_MS = 60_000;
const REFRESH_TIMEOUT_MS = 30_000;

export interface CodexSession {
  accessToken: string;
  accountId: string;
  isFedRamp: boolean;
  refreshToken: string | undefined;
  path: string;
}

type SessionFile = { path: string; data: Record<string, unknown> };
type Tokens = Record<string, unknown>;

/**
 * Why the ChatGPT session cannot carry a request, in the three ways a user has to tell apart:
 *   OAUTH_SESSION_REQUIRED   there is no session (never connected, or disconnected): log in
 *   OAUTH_SESSION_EXPIRED    the session is there but the account refused it (refresh token rejected or missing): log in again
 *   OAUTH_REFRESH_UNAVAILABLE the account could not be reached to renew it (network, 5xx, 429): nothing is wrong with the login, try again
 *   OAUTH_ACCESS_DENIED     the account answered 403: the login is fine but this account may not use the service (plan, region, a block): not "log in again"
 * All four are raised before any generation request is sent, so none of them can have billed anything.
 */
export type CodexSessionErrorCode = "OAUTH_SESSION_REQUIRED" | "OAUTH_SESSION_EXPIRED" | "OAUTH_REFRESH_UNAVAILABLE" | "OAUTH_ACCESS_DENIED";

export class CodexSessionError extends Error {
  readonly status: number;
  constructor(message: string, readonly code: CodexSessionErrorCode = "OAUTH_SESSION_REQUIRED") {
    super(message);
    this.name = "CodexSessionError";
    this.status = code === "OAUTH_REFRESH_UNAVAILABLE" ? 503 : code === "OAUTH_ACCESS_DENIED" ? 403 : 401;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined);
const tokensOf = (data: Record<string, unknown> | undefined): Tokens => (isRecord(data?.tokens) ? data.tokens : {});

function isFedRamp(token: string | undefined): boolean {
  const auth = decodeJwtPayload(token)?.["https://api.openai.com/auth"];
  return isRecord(auth) && auth.chatgpt_account_is_fedramp === true;
}

async function readSessionFile(configDir?: string): Promise<SessionFile | null> {
  for (const candidate of chatgptSessionCandidates(configDir)) {
    try {
      if (candidate.source === "imggen2") secureCredentialFile(candidate.path);
      const parsed: unknown = JSON.parse(await readFile(candidate.path, "utf8"));
      if (isRecord(parsed) && str(tokensOf(parsed).access_token)) return { path: candidate.path, data: parsed };
    } catch (error) {
      if (error instanceof CredentialFilePermissionsError) throw error;
      // Missing or unreadable candidates are skipped, as resolveChatgptSessionFile does.
    }
  }
  return null;
}

function toSession(file: SessionFile): CodexSession {
  const tokens = tokensOf(file.data);
  const accessToken = str(tokens.access_token) as string;
  const idToken = str(tokens.id_token);
  const accountId = str(tokens.account_id) ?? extractChatgptAccountId(idToken, accessToken);
  if (!accountId) throw new CodexSessionError("ChatGPT account id not found in the session file.", "OAUTH_SESSION_EXPIRED");
  return {
    accessToken,
    accountId,
    isFedRamp: isFedRamp(idToken) || isFedRamp(accessToken),
    refreshToken: str(tokens.refresh_token),
    path: file.path,
  };
}

async function writeAtomic(target: string, data: unknown): Promise<void> {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, target);
  await chmod(target, 0o600).catch(() => undefined);
}

export interface TokenRefreshResult {
  access_token?: unknown;
  id_token?: unknown;
  refresh_token?: unknown;
}

export type TokenRefresher = (refreshToken: string) => Promise<TokenRefreshResult>;

export const refreshChatgptTokens: TokenRefresher = async (refreshToken) => {
  const res = await fetch(CHATGPT_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: CHATGPT_OAUTH_CLIENT_ID }),
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  }).catch((cause: unknown) => {
    throw Object.assign(new CodexSessionError("ChatGPT token refresh could not reach the account service.", "OAUTH_REFRESH_UNAVAILABLE"), { cause });
  });
  if (!res.ok) {
    // A refusal of the refresh token (400/401/403) means the login is over; a busy or unreachable account (408, 429, 5xx) means try later.
    const rejected = res.status === 400 || res.status === 401 || res.status === 403;
    throw new CodexSessionError(`ChatGPT token refresh failed with HTTP ${res.status}.`, rejected ? "OAUTH_SESSION_EXPIRED" : "OAUTH_REFRESH_UNAVAILABLE");
  }
  const body: unknown = await res.json().catch(() => null);
  if (!isRecord(body) || !str(body.access_token)) throw new CodexSessionError("ChatGPT token refresh returned no access token.", "OAUTH_REFRESH_UNAVAILABLE");
  return body;
};

export interface CodexSessionStore {
  get(options?: { allowRefresh?: boolean }): Promise<CodexSession>;
  refresh(failedToken: string): Promise<CodexSession>;
}

/** The session file's contents with the tokens a refresh returned; every other key stays as it was. */
function withRefreshedTokens(data: Record<string, unknown>, refreshed: TokenRefreshResult, refreshToken: string): Record<string, unknown> {
  const tokens = tokensOf(data);
  const idToken = str(refreshed.id_token) ?? str(tokens.id_token);
  const accessToken = str(refreshed.access_token) as string;
  return {
    ...data,
    auth_mode: "chatgpt",
    tokens: {
      ...tokens,
      access_token: accessToken,
      ...(idToken ? { id_token: idToken } : {}),
      refresh_token: str(refreshed.refresh_token) ?? refreshToken,
      account_id: str(tokens.account_id) ?? extractChatgptAccountId(idToken, accessToken),
    },
    last_refresh: new Date().toISOString(),
  };
}

export function createCodexSessionStore(options: { configDir?: string; refresher?: TokenRefresher } = {}): CodexSessionStore {
  const refresher = options.refresher ?? refreshChatgptTokens;
  let inflight: Promise<CodexSession> | null = null;

  const load = async () => {
    const file = await readSessionFile(options.configDir);
    if (!file) throw new CodexSessionError("No ChatGPT session.", "OAUTH_SESSION_REQUIRED");
    return file;
  };
  const doRefresh = async (failedToken: string): Promise<CodexSession> => {
    const before = await load();
    const current = str(tokensOf(before.data).access_token);
    // Another writer already rotated the token: use theirs instead of spending ours.
    if (current && current !== failedToken) return toSession(before);
    const refreshToken = str(tokensOf(before.data).refresh_token);
    if (!refreshToken) throw new CodexSessionError("The ChatGPT session cannot be refreshed.", "OAUTH_SESSION_EXPIRED");
    const refreshed = await refresher(refreshToken);
    const after = await load();
    // A login replaced the file while we refreshed: it wins, and the stale refresh is dropped.
    if (str(tokensOf(after.data).access_token) !== current) return toSession(after);
    const next = withRefreshedTokens(after.data, refreshed, refreshToken);
    await writeAtomic(after.path, next);
    return toSession({ path: after.path, data: next });
  };
  const refresh = (failedToken: string) => {
    inflight ??= doRefresh(failedToken).finally(() => { inflight = null; });
    return inflight;
  };
  // A renewal that could not be tried (the account service is unreachable) is not a reason to refuse a token that still works.
  const get = async (readOptions: { allowRefresh?: boolean } = {}) => {
    if (inflight && readOptions.allowRefresh !== false) return inflight;
    const session = toSession(await load());
    const expiresAt = jwtExpiryMs(session.accessToken);
    const expiring = expiresAt !== undefined && expiresAt - Date.now() < EXPIRY_SKEW_MS;
    if (readOptions.allowRefresh === false) {
      if (expiring) throw new CodexSessionError("The existing session needs refresh; single-attempt execution stopped.", "OAUTH_SESSION_EXPIRED");
      return session;
    }
    if (!(session.refreshToken && expiring)) return session;
    const stillValid = expiresAt !== undefined && expiresAt > Date.now();
    return refresh(session.accessToken).catch((error: unknown) => {
      if (stillValid && error instanceof CodexSessionError && error.code === "OAUTH_REFRESH_UNAVAILABLE") return session;
      throw error;
    });
  };

  return { get, refresh };
}
