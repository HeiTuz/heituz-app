import type { GrokStatus } from "../hooks/useGrokStatus";
import type { OAuthStatus } from "../types";
import { accountViewsOf, chatgptViewOf, grokViewOf, type AccountView } from "./accountConnection";

/**
 * Whether the user's own AI account is connected, as the home screen tells it. "unknown" is the time before the server has
 * answered for the Codex account (or it cannot be reached) and while the account service is still starting: nothing is claimed
 * either way, so no "connect" card flashes by for a user who is connected. `expired` names the accounts whose login ended: the home
 * screen asks to log in again instead of asking to connect.
 */
export type SubscriptionConnection =
  | { readonly state: "unknown" }
  | { readonly state: "disconnected"; readonly expired?: readonly string[] }
  | { readonly state: "connected"; readonly lanes: readonly string[] };

const LANE_NAME = { chatgpt: "Codex", grok: "Grok" } as const;
const EXPIRED_NAME = { chatgpt: "ChatGPT", grok: "Grok" } as const;

export function subscriptionConnectionOf(oauth: OAuthStatus | null, grok: GrokStatus | null): SubscriptionConnection {
  const views = accountViewsOf(oauth, grok);
  const all: AccountView[] = [views.chatgpt, views.grok];
  const lanes = all.filter((view) => view.status === "connected").map((view) => LANE_NAME[view.id]);
  if (lanes.length > 0) return { state: "connected", lanes };
  // The answer for the ChatGPT account decides "unknown" (as before): Grok alone not answering is not a reason to hold the card back.
  if (views.chatgpt.status === "unknown") return { state: "unknown" };
  const expired = all.filter((view) => view.status === "expired").map((view) => EXPIRED_NAME[view.id]);
  return expired.length > 0 ? { state: "disconnected", expired } : { state: "disconnected" };
}

/**
 * Whether the account behind one lane is connected, for the "Connect needed" chip on a model-list row. Narrower than the home
 * screen's answer: Grok signed out does not make the GPT row ask for a connection, and only a clear "no account" or "login ended"
 * counts as `disconnected` (Codex `auth_required`, Grok `offline` with the server's `login_required` reason). Grok also reports plain
 * `offline` for a timeout or an unreachable api.x.ai, and the client reports it when the status request itself fails; neither
 * says the account is gone. An account service that is starting, unreachable or in some other trouble says nothing, so a
 * connected user never sees a row ask for a connection while the server is busy.
 */
export type LaneConnection = "connected" | "disconnected" | "unknown";

const laneOfView = (view: AccountView): LaneConnection =>
  view.status === "connected" ? "connected" : view.status === "not_connected" || view.status === "expired" ? "disconnected" : "unknown";

export function laneConnectionOf(lane: string, oauth: OAuthStatus | null, grok: GrokStatus | null): LaneConnection {
  if (lane === "oauth") return laneOfView(chatgptViewOf(oauth));
  if (lane === "grok") return laneOfView(grokViewOf(grok));
  return "unknown";
}
