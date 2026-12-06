import type { Express } from "express";
import type { RouteRuntimeContext } from "../lib/runtimeContext.js";
import { fetchNaiSubscription } from "../lib/naiSubscription.js";
import { readChatgptAccess } from "../lib/chatgptAuth.js";
import { GrokAuthError, XAI_OAUTH_ISSUER, getGrokAccessToken, loadGrokCredentials, type GrokCredentials } from "../lib/xaiAuth.js";
import { authHeaders, codexSessionStore } from "../lib/codexBackend/client.js";
import type { CodexSession } from "../lib/codexBackend/session.js";
import { logWarn } from "../lib/logger.js";
import { isLiveCheck } from "../lib/liveProbe.js";

export interface QuotaWindow {
  label: string;
  percent: number;
  resetsAt: string | null;
}

export interface QuotaResult {
  provider: string;
  account?: { email: string | null; plan: string | null } | null;
  windows: QuotaWindow[];
  error?: boolean;
  authenticated?: boolean;
  upstreamHttpStatus?: number;
  billing?: { usedUsd: number; limitUsd: number };
  nai?: { active: boolean; isNegative: boolean; anlasFixed: number; anlasPurchased: number; meter: "charge" | "missing" };
}

const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const CODEX_SESSION_TIMEOUT_MS = 8_000;

type CodexSessionRead = { session: CodexSession } | "none" | "error";

/** A hung token endpoint must not stall the whole quota response. */
function withSessionTimeout<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error("codex session read timed out")), CODEX_SESSION_TIMEOUT_MS).unref();
    }),
  ]);
}

/** Same session the GPT OAuth lane uses: the file is re-read and a near-expired token refreshes. */
async function readCodexSession(): Promise<CodexSessionRead> {
  try {
    return { session: await withSessionTimeout(codexSessionStore().get({ allowRefresh: !isLiveCheck() })) };
  } catch {
    // A session file exists but the store could not serve it (a refresh or read
    // failure): that is a quota error, not a logged-out account.
    return readChatgptAccess() ? "error" : "none";
  }
}

function codexUsageRequest(session: CodexSession): Promise<Response> {
  return fetch(CODEX_USAGE_URL, {
    headers: authHeaders(session),
    signal: AbortSignal.timeout(8000),
  });
}

async function fetchCodexUsage(session: CodexSession): Promise<QuotaResult> {
  try {
    let resp = await codexUsageRequest(session);
    if (resp.status === 401 && !isLiveCheck()) {
      // The one-shot recovery codexUpstream uses: an invalidated token refreshes once and retries.
      try {
        const fresh = await withSessionTimeout(codexSessionStore().refresh(session.accessToken));
        if (fresh.accessToken !== session.accessToken) {
          await resp.body?.cancel().catch(() => undefined);
          resp = await codexUsageRequest(fresh);
        }
      } catch { /* the first response stands */ }
    }
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) return { provider: "codex", authenticated: false, windows: [], upstreamHttpStatus: resp.status };
      return { provider: "codex", error: true, windows: [], upstreamHttpStatus: resp.status };
    }
    const data = await resp.json() as {
      email?: string | null;
      plan_type?: string | null;
      rate_limit?: {
        primary_window?: { used_percent?: number; reset_at?: number };
        secondary_window?: { used_percent?: number; reset_at?: number };
      };
    };
    const account = { email: data.email ?? null, plan: data.plan_type ?? null };
    const windows: QuotaWindow[] = [];
    if (data.rate_limit?.primary_window) {
      windows.push({
        label: "5h",
        percent: Math.round(data.rate_limit.primary_window.used_percent ?? 0),
        resetsAt: data.rate_limit.primary_window.reset_at
          ? new Date(data.rate_limit.primary_window.reset_at * 1000).toISOString()
          : null,
      });
    }
    if (data.rate_limit?.secondary_window) {
      windows.push({
        label: "7d",
        percent: Math.round(data.rate_limit.secondary_window.used_percent ?? 0),
        resetsAt: data.rate_limit.secondary_window.reset_at
          ? new Date(data.rate_limit.secondary_window.reset_at * 1000).toISOString()
          : null,
      });
    }
    return { provider: "codex", account, windows };
  } catch {
    return { provider: "codex", error: true, windows: [] };
  }
}

function grokTierFromLimit(val: number): string {
  if (val >= 150_000) return "SuperGrok Heavy";
  if (val >= 15_000) return "SuperGrok";
  return `SuperGrok (${val} val)`;
}

interface GrokTokenCandidate {
  token: string;
  source: string;
  email: string | null;
  authMode: string | null;
  issuer: string | null;
  userId: string | null;
}

const GROK_BILLING_URL = "https://cli-chat-proxy.grok.com/v1/billing";
const GROK_CREDITS_URL = `${GROK_BILLING_URL}?format=credits`;
const GROK_USER_URL = "https://cli-chat-proxy.grok.com/v1/user";

/**
 * The usage card asks with HeiTuz's own Grok session only (lib/xaiCredentialStore.ts). The Grok CLI's own login file (in its
 * dot folder under the home directory) is another program's login and is never read: a user who logged in only there sees the card as not connected.
 * The session comes from the xAI OIDC login (issuer auth.x.ai), and its account id is the OIDC subject the weekly endpoint wants as user id.
 */
function ownGrokCandidate(creds: GrokCredentials, token: string): GrokTokenCandidate {
  return {
    token,
    source: "imggen2:grok-auth-json",
    email: creds.email ?? null,
    authMode: "oidc",
    issuer: XAI_OAUTH_ISSUER,
    userId: creds.accountId ?? null,
  };
}

function readOwnGrokCandidates(configDir?: string): GrokTokenCandidate[] {
  const own = loadGrokCredentials(configDir);
  return own && own.accessToken.trim() ? [ownGrokCandidate(own, own.accessToken)] : [];
}

function isWeeklyCandidate(candidate: GrokTokenCandidate): boolean {
  return (candidate.authMode === "oidc" || candidate.authMode === "external")
    && candidate.issuer === "https://auth.x.ai"
    && Boolean(candidate.userId?.trim());
}

/**
 * The client version the weekly endpoint wants in its `x-grok-client-version` header. It is this app's own constant (plan section 9 item 28):
 * nothing is read from the Grok CLI's folder or from a `grok` binary, so the card does not depend on that CLI being installed.
 */
export const WEEKLY_CREDITS_CLIENT_VERSION = "1.0.52";

export function inspectGrokWeeklyEligibility(configDir?: string) {
  const candidates = readOwnGrokCandidates(configDir);
  const eligibleCandidates = candidates.filter(isWeeklyCandidate);
  const reason = candidates.length === 0 ? "no-auth"
    : eligibleCandidates.length === 0 ? "missing-user-id"
      : "ok";
  return {
    eligible: reason === "ok",
    reason,
    candidateCount: eligibleCandidates.length,
    clientVersion: WEEKLY_CREDITS_CLIENT_VERSION,
  };
}

export function parseGrokCreditsResponse(value: unknown): { percent: number; periodEnd: string } | null {
  if (!value || typeof value !== "object") return null;
  const config = (value as Record<string, unknown>).config;
  if (!config || typeof config !== "object") return null;
  const currentPeriod = (config as Record<string, unknown>).currentPeriod;
  if (!currentPeriod || typeof currentPeriod !== "object") return null;
  const period = currentPeriod as Record<string, unknown>;
  if (period.type !== "USAGE_PERIOD_TYPE_WEEKLY" || typeof period.end !== "string" || !Number.isFinite(Date.parse(period.end))) return null;
  const rawPercent = (config as Record<string, unknown>).creditUsagePercent;
  if (rawPercent !== undefined && (typeof rawPercent !== "number" || !Number.isFinite(rawPercent))) return null;
  return {
    percent: Math.round(Math.min(100, Math.max(0, rawPercent as number | undefined ?? 0))),
    periodEnd: period.end,
  };
}

async function fetchGrokWeeklyCredits(candidate: GrokTokenCandidate, clientVersion: string) {
  try {
    const response = await fetch(GROK_CREDITS_URL, {
      headers: {
        Authorization: `Bearer ${candidate.token}`,
        "X-XAI-Token-Auth": "xai-grok-cli",
        "x-authenticateresponse": "authenticate-response",
        "x-userid": candidate.userId!,
        "x-grok-client-version": clientVersion,
        "x-grok-client-mode": "headless",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    return parseGrokCreditsResponse(await response.json());
  } catch (err) {
    logWarn("quota", "grok_weekly_credits_failed", { errorName: err instanceof Error ? err.name : typeof err });
    return null;
  }
}

export async function fetchGrokBilling(configDir?: string): Promise<QuotaResult> {
  if (!loadGrokCredentials(configDir)) return { provider: "grok", authenticated: false, windows: [] };
  // getGrokAccessToken refreshes a near-expired token and writes the rotated session back to the app's own file.
  let token: string;
  try {
    token = await getGrokAccessToken({ ...(configDir !== undefined ? { configDir } : {}), allowRefresh: !isLiveCheck() });
  } catch (err) {
    if (err instanceof GrokAuthError && err.code === "GROK_AUTH_REQUIRED") return { provider: "grok", authenticated: false, windows: [] };
    logWarn("quota", "grok_session_refresh_failed", { errorName: err instanceof Error ? err.name : typeof err });
    return { provider: "grok", authenticated: true, windows: [] };
  }
  const session = loadGrokCredentials(configDir);
  if (!session) return { provider: "grok", authenticated: false, windows: [] };
  const candidates = [ownGrokCandidate(session, token)];

  for (const candidate of candidates.filter(isWeeklyCandidate)) {
    const weekly = await fetchGrokWeeklyCredits(candidate, WEEKLY_CREDITS_CLIENT_VERSION);
    if (weekly) {
      return {
        provider: "grok",
        account: { email: candidate.email, plan: "SuperGrok" },
        windows: [{ label: "weekly", percent: weekly.percent, resetsAt: weekly.periodEnd }],
      };
    }
  }

  for (const candidate of candidates) {
    try {
      const headers = { Authorization: `Bearer ${candidate.token}` };
      const [billingRes, userRes] = await Promise.allSettled([
        fetch(GROK_BILLING_URL, { headers, signal: AbortSignal.timeout(8000) }),
        fetch(GROK_USER_URL, { headers, signal: AbortSignal.timeout(5000) }),
      ]);
      if (billingRes.status !== "fulfilled" || !billingRes.value.ok) continue;
      const billing = (await billingRes.value.json() as {
        config: { monthlyLimit: { val: number }; used: { val: number }; billingPeriodEnd: string };
      }).config;
      const limit = billing.monthlyLimit.val;
      const used = billing.used.val;
      let email = candidate.email;
      if (userRes.status === "fulfilled" && userRes.value.ok) {
        const user = await userRes.value.json() as { email?: string };
        email = user.email ?? email;
      }
      return {
        provider: "grok",
        account: { email, plan: grokTierFromLimit(limit) },
        windows: [{
          label: "monthly",
          percent: limit > 0 ? Math.round((used / limit) * 100) : 0,
          resetsAt: billing.billingPeriodEnd,
        }],
        billing: { usedUsd: used / 100, limitUsd: limit / 100 },
      };
    } catch (err) { logWarn("quota", "grok_billing_failed", { errorName: err instanceof Error ? err.name : typeof err }); }
  }
  return { provider: "grok", authenticated: true, windows: [] };
}

export async function fetchNaiQuota(ctx: RouteRuntimeContext): Promise<QuotaResult> {
  const result = await fetchNaiSubscription(ctx);
  if (result.ok === false) return {
    provider: "nai", windows: [],
    ...(result.status === 401 ? { authenticated: false } : { error: true }),
  };
  const { active, tier, battery, anlas } = result.snapshot;
  const nextPercentAt = battery?.timeUntilNextPercentSec == null
    ? null : new Date(Date.now() + battery.timeUntilNextPercentSec * 1000);
  return {
    provider: "nai",
    account: { email: null, plan: active ? `Tier ${tier}` : "inactive" },
    windows: battery ? [{
      label: "v5-battery", percent: battery.percent,
      resetsAt: nextPercentAt && Number.isFinite(nextPercentAt.getTime()) ? nextPercentAt.toISOString() : null,
    }] : [],
    nai: {
      active, isNegative: battery?.isNegative ?? false,
      anlasFixed: anlas.fixed, anlasPurchased: anlas.purchased,
      meter: battery ? "charge" : "missing",
    },
  };
}

export function registerQuotaRoutes(app: Express, ctx: RouteRuntimeContext) {
  app.get("/api/quota", async (req, res) => {
    try {
      if (req.query.provider !== undefined && req.query.provider !== "codex") { res.status(400).json({ error: "Unsupported quota provider" }); return; }
      const read = await readCodexSession();
      const codexResult = typeof read === "object"
        ? fetchCodexUsage(read.session)
        : Promise.resolve<QuotaResult>({
          provider: "codex",
          ...(read === "error" ? { error: true } : { authenticated: false }),
          windows: [],
        });
      if (req.query.provider === "codex") { res.json({ codex: await codexResult }); return; }
      const [codex, grok, nai] = await Promise.all([
        codexResult,
        fetchGrokBilling(ctx.grokAuthConfigDir),
        fetchNaiQuota(ctx),
      ]);
      res.json({ codex, grok, nai });
    } catch {
      res.status(500).json({ error: "Failed to fetch quota" });
    }
  });
}
