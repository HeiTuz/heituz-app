import type { GrokStatus } from "../hooks/useGrokStatus";
import type { OAuthStatus, ProviderAuthStatus } from "../types";

/**
 * The state of the AI accounts the user connected (ChatGPT, Grok), as every screen tells it: the settings block, the home screen,
 * the create form's model list. They all read the same two status answers and this one function turns them into the same words, so
 * a screen cannot say "connected" while another says "log in again".
 *
 *   unknown        not read yet, the server is unreachable, or the account service is still starting: nothing is claimed
 *   connected      the account carries requests
 *   not_connected  there is no session (never connected, or disconnected)
 *   expired        there is a session the account no longer accepts (refresh refused, revoked): log in again
 *   unavailable    the session is probably fine but the account cannot be reached or used right now
 *
 * `problem` is the same fact in the four ways a user has to tell apart; it is null while the account can be used (or is unknown).
 */
export type AccountId = "chatgpt" | "grok";
export type AccountStatus = "unknown" | "connected" | "not_connected" | "expired" | "unavailable";
export type AccountProblem = "login_required" | "expired" | "limit_reached" | "temporary" | "access_denied";

export interface AccountView {
  readonly id: AccountId;
  readonly status: AccountStatus;
  readonly problem: AccountProblem | null;
  readonly email?: string;
  readonly plan?: string;
}

export interface AccountViews {
  readonly chatgpt: AccountView;
  readonly grok: AccountView;
}

const make = (id: AccountId, status: AccountStatus, problem: AccountProblem | null, auth?: ProviderAuthStatus): AccountView => ({
  id, status, problem,
  ...(auth?.email ? { email: auth.email } : {}),
  ...(auth?.plan ? { plan: auth.plan } : {}),
});

/** A session the server has but the account refuses is "expired"; no session at all is "not connected". */
const sessionIsDead = (auth: ProviderAuthStatus | undefined): boolean => auth?.health === "reauth_required";

export function chatgptViewOf(oauth: OAuthStatus | null): AccountView {
  if (!oauth || oauth.status === "starting") return make("chatgpt", "unknown", null);
  const auth = oauth.auth;
  if (oauth.status === "ready") return make("chatgpt", "connected", null, auth);
  if (oauth.status === "auth_required") {
    return sessionIsDead(auth) ? make("chatgpt", "expired", "expired", auth) : make("chatgpt", "not_connected", "login_required", auth);
  }
  // offline: the server could not confirm the account. With no session on disk that is still "not connected".
  return auth?.health === "not_logged_in" ? make("chatgpt", "not_connected", "login_required", auth) : make("chatgpt", "unavailable", "temporary", auth);
}

export function grokViewOf(grok: GrokStatus | null, auth: ProviderAuthStatus | undefined = grok?.auth): AccountView {
  if (!grok) return make("grok", "unknown", null);
  if (grok.status === "ready") return make("grok", "connected", null, auth);
  if (grok.status === "error" && grok.reason === "access_denied") return make("grok", "unavailable", "access_denied", auth);
  if (grok.status === "offline" && grok.reason === "login_required") {
    // The probe was told to log in. A session file that exists is one the account turned away; none means never connected.
    return auth && auth.health !== "not_logged_in" ? make("grok", "expired", "expired", auth) : make("grok", "not_connected", "login_required", auth);
  }
  if (auth?.health === "not_logged_in") return make("grok", "not_connected", "login_required", auth);
  // A timeout, an unreachable api.x.ai, a refresh that could not be tried, a model list without an image model: the login is not the problem.
  return make("grok", "unavailable", "temporary", auth);
}

export function accountViewsOf(oauth: OAuthStatus | null, grok: GrokStatus | null): AccountViews {
  return { chatgpt: chatgptViewOf(oauth), grok: grokViewOf(grok, grok?.auth ?? oauth?.grokAuth) };
}

/** The usage windows of a connected account (the quota read): one at 100% means its limit is reached until it resets. */
export function withUsageLimit(view: AccountView, windows: ReadonlyArray<{ percent: number }> | undefined): AccountView {
  if (view.status !== "connected" || !windows?.some((window) => window.percent >= 100)) return view;
  return { ...view, problem: "limit_reached" };
}

export const ACCOUNT_LABEL: Record<AccountId, string> = { chatgpt: "ChatGPT", grok: "Grok" };

/** Fired when the account may have changed (a login, a disconnect, a failure that says the login ended), so every screen reads it again. */
export const ACCOUNT_CHANGED_EVENT = "imggen2.oauth-changed";

export function notifyAccountChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT));
}
