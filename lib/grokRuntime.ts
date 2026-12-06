/**
 * Grok transport runtime: where a Grok request goes and which credential it carries.
 *
 * Both Grok lanes call https://api.x.ai directly. They differ only in where the bearer
 * comes from: `grok` uses the xAI OAuth session in HeiTuz's own grok-auth.json (lib/xaiAuth.ts),
 * `grok-api` uses the configured XAI_API_KEY. No proxy sits in front of the `grok` lane.
 *
 * Stays a leaf: authentication, the development build gate and types. No config, routes, or adapters.
 */
import type { RouteRuntimeContext } from "./runtimeContext.js";
import { getGrokAccessToken, type XaiTokenRetryDeps } from "./xaiAuth.js";
import { isLiveCheck } from "./liveProbe.js";

export type GrokLane = "grok" | "grok-api";

export type GrokCredential =
  | { kind: "api-key"; key: string }
  | { kind: "oauth"; token: string };

export function getGrokDirectBaseUrl(): string {
  return "https://api.x.ai";
}

export function grokAuthHeaders(credential: GrokCredential, version?: string): Record<string, string> {
  const bearer = credential.kind === "api-key" ? credential.key : credential.token;
  return { "Content-Type": "application/json", Authorization: `Bearer ${bearer}`,
    ...(version ? { "User-Agent": `HeiTuz/${version}` } : {}) };
}

export function getGrokEndpoint(
  path = "/v1/images/generations",
  credential: GrokCredential,
  version?: string,
): { url: string; headers: Record<string, string> } {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return { url: `${getGrokDirectBaseUrl()}${normalizedPath}`, headers: grokAuthHeaders(credential, version) };
}

export interface ResolveGrokCredentialOptions {
  forceRefresh?: boolean;
  /** The OAuth token that just got a 401; skips the refresh when the file already moved on. */
  rejectedAccessToken?: string;
  signal?: AbortSignal;
  deps?: XaiTokenRetryDeps;
}

function grokCredentialError(code: string, status: number, message: string): Error & { code: string; status: number } {
  return Object.assign(new Error(message), { code, status });
}

/**
 * The single place a Grok lane turns into a bearer. For `grok` this may refresh the OAuth
 * session, so it is async; GrokAuthError (GROK_AUTH_REQUIRED / GROK_AUTH_REFRESH_FAILED)
 * propagates unchanged. For `grok-api` a missing key is GROK_API_KEY_MISSING, the same code
 * the execution admission check emits.
 */
export async function resolveGrokCredential(
  ctx: RouteRuntimeContext,
  lane: GrokLane,
  opts: ResolveGrokCredentialOptions = {},
): Promise<GrokCredential> {
  if (lane === "grok-api") {
    const key = typeof ctx.xaiApiKey === "string" ? ctx.xaiApiKey.trim() : "";
    if (!key) throw grokCredentialError("GROK_API_KEY_MISSING", 401, "Grok API key is required for grok-api");
    return { kind: "api-key", key };
  }
  const token = await getGrokAccessToken({
    ...(isLiveCheck() ? { allowRefresh: false } : {}),
    ...(opts.forceRefresh !== undefined ? { forceRefresh: opts.forceRefresh } : {}),
    ...(opts.rejectedAccessToken !== undefined ? { rejectedAccessToken: opts.rejectedAccessToken } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.deps !== undefined ? { deps: opts.deps } : {}),
    ...(ctx.grokAuthConfigDir !== undefined ? { configDir: ctx.grokAuthConfigDir } : {}),
  });
  return { kind: "oauth", token };
}

/**
 * Runs `doFetch` with a fresh credential and, on a 401 from an OAuth bearer, refreshes
 * exactly once and replays. Nesting is fixed: this wrapper sits OUTSIDE grokFetchWithRetry
 * (the 5xx/reset retrier), which cannot rebuild headers itself. grokUpstreamRetry stays a
 * leaf and never sees credentials. A 401 arrives before any generation is billed, so the
 * single replay is safe even for the non-idempotent image and video-start calls.
 */
export async function fetchWithGrokAuth<R extends { status: number }>(
  ctx: RouteRuntimeContext,
  lane: GrokLane,
  doFetch: (credential: GrokCredential) => Promise<R>,
  opts: Pick<ResolveGrokCredentialOptions, "signal" | "deps"> = {},
): Promise<R> {
  const first = await resolveGrokCredential(ctx, lane, opts);
  const res = await doFetch(first);
  if (isLiveCheck() || first.kind !== "oauth") return res;
  // A WKE 403 is a pre-processing token rejection, not a permission denial.
  const stale403 = res instanceof Response && res.status === 403
    && isGrokTokenRejection({ code: "GROK_AUTH_FAILED", upstreamStatus: 403, message: await res.clone().text() });
  if (res.status !== 401 && !stale403) return res;
  const second = await resolveGrokCredential(ctx, lane, { ...opts, forceRefresh: true, rejectedAccessToken: first.token });
  return doFetch(second);
}

/**
 * A 401 on a Grok request: the account refused the token, before any work was done. This is the one failure a fresh token can fix.
 * (The error also carries `upstreamStatus`, so a 403 refusal is not mistaken for it.)
 */
export function isGrokTokenRejection(error: unknown): boolean {
  const failure = error as { code?: unknown; upstreamStatus?: unknown; message?: unknown } | null;
  return failure?.code === "GROK_AUTH_FAILED"
    && (failure.upstreamStatus === 401 || (failure.upstreamStatus === 403 && typeof failure.message === "string"
      && (failure.message.includes("[WKE=unauthenticated:") || failure.message.includes("OAuth2 access token could not be validated"))));
}

/**
 * Runs a whole Grok image request (prompt planning and the render) with `credential`. If the account answers 401 anywhere in it, the
 * OAuth session is refreshed once and the request runs again with the new token; a request refused for its token produced and billed
 * nothing, so replaying it cannot pay twice. An API key has nothing to refresh, a second refusal is the answer, and a token that did not
 * change after a refresh is not retried.
 */
export async function withGrokAuthRetry<T>(
  ctx: RouteRuntimeContext,
  credential: GrokCredential,
  signal: AbortSignal | undefined,
  run: (credential: GrokCredential) => Promise<T>,
): Promise<T> {
  try {
    return await run(credential);
  } catch (error) {
    if (isLiveCheck() || credential.kind !== "oauth" || !isGrokTokenRejection(error)) throw error;
    const fresh = await resolveGrokCredential(ctx, "grok", {
      forceRefresh: true, rejectedAccessToken: credential.token, ...(signal ? { signal } : {}),
    });
    if (fresh.kind === "oauth" && fresh.token === credential.token) throw error;
    return run(fresh);
  }
}
