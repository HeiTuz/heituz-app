import { readChatgptAccess } from "../../chatgptAuth.js";
import { usesNativeOAuth } from "../../codexBackend/index.js";
import { apiKeyIdentity, createLaneGate, laneCooldownKey, OPEN_LANE_GATE, type LaneGate } from "../../laneCooldown.js";
import { oauthRateLimitRetryConfig } from "../../oauthRateLimit.js";
import type { ImageExecutionRequest } from "../../providers/execution/index.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { loadGrokCredentials } from "../../xaiCredentialStore.js";

/**
 * The cooldown gate of one classic job (lib/laneCooldown.ts): which account the job's lane is talking to. A lane or an account that
 * cannot be named gets an open gate, because a cooldown that cannot tell accounts apart would block the wrong one. GPT OAuth is named
 * only on the native transport, where the session file is the account; behind an external proxy the account is the proxy's.
 */
export function openLaneGate(ctx: RuntimeContext, provider: ImageExecutionRequest["provider"]): LaneGate {
  const identity = accountOf(ctx, provider);
  if (!identity || (provider !== "oauth" && provider !== "grok" && provider !== "grok-api")) return OPEN_LANE_GATE;
  const { maxDelayMs } = oauthRateLimitRetryConfig(ctx.config?.oauth?.rateLimitRetry);
  return createLaneGate(laneCooldownKey(provider, identity), maxDelayMs);
}

function accountOf(ctx: RuntimeContext, provider: ImageExecutionRequest["provider"]): string | null {
  if (provider === "oauth") {
    if (!usesNativeOAuth(ctx)) return null;
    // The account id is read from the session file the render will use, without renewing the token: a login the render cannot use is
    // the render's to report, and asking the account service twice would only repeat a refusal.
    return readChatgptAccess()?.accountId || null;
  }
  if (provider === "grok") {
    const creds = loadGrokCredentials(ctx.grokAuthConfigDir);
    return creds?.accountId ?? creds?.email ?? null;
  }
  if (provider === "grok-api") {
    const key = typeof ctx.xaiApiKey === "string" ? ctx.xaiApiKey.trim() : "";
    return key ? apiKeyIdentity(key) : null;
  }
  return null;
}
