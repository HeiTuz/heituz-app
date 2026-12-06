import type { CreditPlanAnswer } from "../../../shared/cloud/plans";
import { ACCOUNT_LABEL } from "./accountConnection";
import type { AccountStatus, ImageAccountState } from "./accountStatus";
import type { SubscriptionConnection } from "./subscriptionConnection";

/**
 * The credits a signed-in user holds, as far as the home screen needs them. Nothing supplies this before the credit plans exist
 * (P6a), so the home screen passes none and the states below that need it do not come up.
 */
export interface HomeCredits {
  readonly available: number;
  /** A credit plan is active (credits are due at the next grant even when none are left now). */
  readonly activePlan: boolean;
}

/**
 * What the account area of the home screen shows. The state is the shared account status's own (`AccountStatus.image.state`, the one the
 * phone's account chip and the rail's account item read), so the card and the chip cannot say two things about the same state: a server that
 * cannot read the key status is "could not check" on both. The connection (ChatGPT, Grok sign-in answers) only adds what the status does not
 * carry: the name of an account whose login ended. The connection is the first step for everyone and not a condition of using credit models, so a
 * user with credits and no connection gets the balance and a quiet hint instead of the connect card.
 */
export type HomeAccountState =
  /** Not asked yet (the status reads are in flight): nothing is claimed, so no card flashes by. */
  | { readonly kind: "unknown" }
  /** The status could not be read (a failed read, not a "no"): the card says so and offers to check again. */
  | { readonly kind: "unreadable" }
  /** Nothing connected, no credits (or none known). `expired` names accounts whose login ended: the card asks to log in again. */
  | { readonly kind: "connect"; readonly expired?: readonly string[] }
  /** Nothing connected, credits held. */
  | { readonly kind: "creditsOnly"; readonly credits: HomeCredits }
  /** An account (or a key) is connected; the balance joins it when credits are held. `lanes` is empty when only an API key carries the requests. */
  | { readonly kind: "connected"; readonly lanes: readonly string[]; readonly credits: HomeCredits | null };

/** The one category both the card and the phone's chip fall into for an account state. `needed` covers both "not connected" and "log in again". */
export type HomeAccountCategory = "checking" | "unreadable" | "needed" | "connected";

const hasCredits = (credits: HomeCredits | null | undefined): credits is HomeCredits =>
  credits != null && (credits.available > 0 || credits.activePlan);

/** The card's state for an account status. `connection` is read only for the names of expired logins. */
export function homeAccountStateOf(status: Pick<AccountStatus, "image">, connection: SubscriptionConnection, credits: HomeCredits | null = null): HomeAccountState {
  const held = hasCredits(credits) ? credits : null;
  switch (status.image.state) {
    case "checking": return { kind: "unknown" };
    case "unreadable": return { kind: "unreadable" };
    case "connected": return { kind: "connected", lanes: status.image.connected.map((id) => ACCOUNT_LABEL[id]), credits: held };
    case "notConnected": {
      if (held) return { kind: "creditsOnly", credits: held };
      return connection.state === "disconnected" && connection.expired && connection.expired.length > 0 ? { kind: "connect", expired: connection.expired } : { kind: "connect" };
    }
  }
}

/** Which category a card state belongs to. A chip and a card agree when this equals `categoryOfImageState` of the status they both read. */
export function homeAccountCategoryOf(state: HomeAccountState): HomeAccountCategory {
  switch (state.kind) {
    case "unknown": return "checking";
    case "unreadable": return "unreadable";
    case "connected": return "connected";
    default: return "needed";
  }
}

/** The category of an image account state, as the chip's word names it. */
export function categoryOfImageState(state: ImageAccountState): HomeAccountCategory {
  switch (state) {
    case "checking": return "checking";
    case "unreadable": return "unreadable";
    case "connected": return "connected";
    case "notConnected": return "needed";
  }
}

/**
 * Where the HeiTuz sign-in suggestion shows. Only a credit answer of `signedOut` asks for it; signed in, still loading, failed or
 * `unavailable` (no cloud configured) say nothing. `connect`: under the connect action; `account`: a dismissible line for a user
 * whose AI account is already connected. Connecting an account stays the main action and nothing waits on the sign-in.
 */
export type SignInNudge = "none" | "connect" | "account";

export function signInNudgeOf(answer: CreditPlanAnswer | null, state: HomeAccountState): SignInNudge {
  if (answer?.state !== "signedOut") return "none";
  if (state.kind === "connect") return "connect";
  return state.kind === "connected" ? "account" : "none";
}
