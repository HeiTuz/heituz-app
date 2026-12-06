import type { RuntimeContext } from "./runtimeContext.js";
import { resolveChatgptSession } from "./chatgptAuth.js";

/**
 * Whether the ChatGPT (GPT OAuth) account is actually usable.
 *
 * `oauthReadyState === "ready"` alone does not mean the user is logged in: with the native
 * transport (server.ts) the ready flag is set without any session file, so "ready" there
 * means "the transport booted", not "there is a session to serve requests with".
 */
export type ChatgptAccountState = "ready" | "login_required" | "unknown";

export function chatgptAccountState(
  ctx: Pick<RuntimeContext, "oauthReadyState" | "oauthTransport">,
  readSession: () => unknown = resolveChatgptSession,
): ChatgptAccountState {
  switch (ctx.oauthReadyState) {
    case "failed":
    case "disabled": return "login_required";
    case "starting":
    case undefined: return "unknown";
    case "ready":
      // Only the native transport serves requests from the local session file, so only
      // there does a missing readable file prove the account is not connected. Proxy
      // (and unset) transports keep their session on the external proxy, which the
      // local files say nothing about.
      if (ctx.oauthTransport === "native" && readSession() === null) return "login_required";
      return "ready";
  }
}
