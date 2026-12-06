import type { RouteRuntimeContext } from "./runtimeContext.js";
import { fetchWithGrokAuth, getGrokEndpoint } from "./grokRuntime.js";

/**
 * Whether the Grok account answers right now: one models request with the stored session (refreshed once if it has to be), read as the
 * four statuses the UI switches on. It is what the settings card and the MPW engine both ask, so they say the same thing.
 * The probe asks api.x.ai directly, so it reports on the credential the generation lane actually uses.
 */
export interface GrokLiveStatus {
  status: "ready" | "no_image_model" | "error" | "offline";
  models?: string[];
  reason?: string;
}

function statusFromError(error: unknown): GrokLiveStatus {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "GROK_AUTH_REQUIRED") return { status: "offline", reason: "login_required" };
  if (code === "GROK_AUTH_ACCESS_DENIED") return { status: "error", reason: "access_denied" };
  if (code === "GROK_AUTH_REFRESH_FAILED") {
    return { status: "error", reason: error instanceof Error ? error.message : "token refresh failed" };
  }
  return { status: "offline" };
}

export async function grokLiveStatus(ctx: RouteRuntimeContext): Promise<GrokLiveStatus> {
  const timeoutMs = ctx.config?.grokProvider?.statusTimeoutMs ?? 3000;
  try {
    const r = await fetchWithGrokAuth(ctx, "grok", (credential) => {
      const { url, headers } = getGrokEndpoint("/v1/models", credential);
      return fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    });
    if (r.ok) {
      const data = await r.json() as { data?: { id?: unknown }[] };
      const models: string[] = (data?.data ?? []).map((m) => m?.id).filter((id): id is string => typeof id === "string" && id.length > 0);
      return { status: models.some((m) => m.startsWith("grok-imagine")) ? "ready" : "no_image_model", models };
    }
    // The account answered 401 even with a fresh token: the login is over, not "temporarily unavailable".
    if (r.status === 401) return { status: "offline", reason: "login_required" };
    return { status: "error", reason: `HTTP ${r.status}` };
  } catch (error) {
    return statusFromError(error);
  }
}
